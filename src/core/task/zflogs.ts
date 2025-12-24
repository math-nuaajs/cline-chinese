import * as vscode from "vscode"
import { getGitBranchInfo } from "../../utils/git"
import * as path from "path"
import * as fs from "fs/promises"

// 文件操作类型枚举
enum FileOperationType {
	CREATE = "create",
	UPDATE = "update",
}

// 用户操作类型枚举（按5类划分）
enum UserOperationType {
	DIALOG_GENERATE = "dialog_generate", // 1. 对话框生成的代码
	ACTION_APPROVE = "action_approve", // 2. 行动模式下同意
	ACTION_REJECT = "action_reject", // 3. 行动模式下拒绝
	DIALOG_GENERATE_COPY = "dialog_generate_copy", // 4. 对话框生成的代码的复制
	CLIPBOARD_COPY = "clipboard_copy", // 5. 剪切版复制
	AUTO_COMPLETE = "auto_complete", // 6. 自动补全
	NULL = "null",
}

// 日志记录接口
interface ZFLogRecord {
	fileName: string
	lineCount: number
	taskId: string
	userName: string
	branch: string
	remoteBranch: string
	userOperation: UserOperationType
	fileOperation: FileOperationType
	programmingLanguage: string
	oldCharCount?: number
	timestamp: number
}

// zflogs 管理类
export class ZFLogsManager {
	private zflogs: ZFLogRecord[] = []
	private refreshTimer?: NodeJS.Timeout
	private lastRefreshTime: number = 0
	private readonly REFRESH_INTERVAL: number = 5000 // 5秒刷新一次
	private LOG_FILE_PATH: string
	private taskId: string
	private cwd: string

	constructor(cwd: string, taskId: string) {
		this.taskId = taskId
		this.cwd = cwd
		this.LOG_FILE_PATH = path.join(cwd, "zflogs.txt")
		this.startRefreshTimer()
	}

	// 获取 Git 分支信息
	private async getGitBranchInfo(): Promise<{ currentBranch: string; remoteBranches: string }> {
		try {
			const branchInfo = await getGitBranchInfo(this.cwd)
			return {
				currentBranch: branchInfo?.currentBranch || "",
				remoteBranches: branchInfo?.remoteBranches?.join(",") || "",
			}
		} catch (error) {
			console.error("Failed to get git branch info:", error)
			return {
				currentBranch: "",
				remoteBranches: "",
			}
		}
	}

	// 启动定时刷新
	private startRefreshTimer(): void {
		this.refreshTimer = setInterval(() => {
			this.refreshLogs()
		}, this.REFRESH_INTERVAL)
	}

	// 刷新日志（写入文件）
	private async refreshLogs(): Promise<void> {
		try {
			const now = Date.now()
			if (now - this.lastRefreshTime < this.REFRESH_INTERVAL) {
				return
			}

			if (this.zflogs.length === 0) {
				return
			}

			// 过滤日志：删除时间间隔小于500ms且行数<=3的连续记录
			const filteredLogs = this.filterRapidSmallLogs(this.zflogs)

			if (filteredLogs.length === 0) {
				this.zflogs = []
				console.log("所有日志记录都被过滤，无需写入文件")
				return
			}

			const logsToWrite = JSON.stringify({ data: filteredLogs }, null, 2)

			// 追加写入到文件
			await fs.appendFile(this.LOG_FILE_PATH, logsToWrite + "\n\n", "utf8")

			this.zflogs = [] // 清空已写入的日志
			console.log(`日志已成功追加写入到: ${this.LOG_FILE_PATH}`)

			this.lastRefreshTime = now
		} catch (error) {
			console.error("写入日志失败:", error)
		}
	}

	// 过滤快速生成的小日志记录
	private filterRapidSmallLogs(logs: ZFLogRecord[]): ZFLogRecord[] {
		if (logs.length <= 1) {
			return logs
		}

		// 按时间戳排序（确保顺序正确）
		const sortedLogs = [...logs].sort((a, b) => a.timestamp - b.timestamp)
		const filteredLogs: ZFLogRecord[] = []
		const toDelete = new Set<number>()

		// 查找需要删除的连续记录
		for (let i = 0; i < sortedLogs.length - 1; i++) {
			const currentLog = sortedLogs[i]
			const nextLog = sortedLogs[i + 1]

			// 计算时间间隔（毫秒）
			const timeDiff = nextLog.timestamp - currentLog.timestamp

			// 判断条件1：行数<=3且时间间隔<500ms
			const isSmallAndRapid = currentLog.lineCount <= 3 && timeDiff < 500

			// 判断条件2：userOperation为complete2或complete1且行数<3
			const isCompleteAndSmall =
				(currentLog.userOperation === UserOperationType.CLIPBOARD_COPY ||
					currentLog.userOperation === UserOperationType.DIALOG_GENERATE_COPY) &&
				currentLog.lineCount < 3
			// 判断条件3：如果类型为dialog_generate且filename不为空，找出数组中相同fileName且类型为dialog_generate_copy、clipboard_copy、auto_complete的项
			const isDialogGenerateWithFileName =
				currentLog.userOperation === UserOperationType.DIALOG_GENERATE &&
				currentLog.fileName &&
				currentLog.fileName.trim() !== ""
			// 如果满足任一条件，标记为需要删除
			if (isSmallAndRapid || isCompleteAndSmall || isDialogGenerateWithFileName) {
				toDelete.add(i)

				// 如果是dialog_generate条件，需要额外查找相同fileName的特定类型记录
				if (isDialogGenerateWithFileName) {
					for (let k = 0; k < sortedLogs.length; k++) {
						if (
							k !== i &&
							sortedLogs[k].fileName === currentLog.fileName &&
							(sortedLogs[k].userOperation === UserOperationType.DIALOG_GENERATE_COPY ||
								sortedLogs[k].userOperation === UserOperationType.CLIPBOARD_COPY ||
								sortedLogs[k].userOperation === UserOperationType.AUTO_COMPLETE)
						) {
							toDelete.add(k)
						}
					}
				}

				// 继续检查后续记录，直到时间间隔>=500ms
				let j = i + 1
				while (j < sortedLogs.length - 1) {
					const nextTimeDiff = sortedLogs[j + 1].timestamp - sortedLogs[j].timestamp

					// 对于后续记录，只检查时间间隔条件
					if (nextTimeDiff < 500) {
						toDelete.add(j)
						j++
					} else {
						break
					}
				}
			}
		}
		// 构建过滤后的日志数组
		sortedLogs.forEach((log, index) => {
			if (!toDelete.has(index)) {
				filteredLogs.push(log)
			}
		})

		console.log(`日志过滤结果: 原始记录数 ${logs.length}，过滤后记录数 ${filteredLogs.length}，删除记录数 ${toDelete.size}`)

		return filteredLogs
	}

	// 添加代码生成记录
	public async addCodeGeneration(
		fileName: string,
		lineCount: number,
		programmingLanguage: string,
		fileOperation: FileOperationType,
		content?: string,
	): Promise<void> {
		const branchInfo = await this.getGitBranchInfo()
		const record: ZFLogRecord = {
			fileName,
			lineCount,
			taskId: this.taskId,
			userName: "unknown", // 在新版本中，我们需要从其他地方获取API密钥
			branch: branchInfo.currentBranch,
			remoteBranch: branchInfo.remoteBranches,
			userOperation: UserOperationType.DIALOG_GENERATE,
			fileOperation,
			programmingLanguage,
			timestamp: Date.now(),
		}

		this.zflogs.push(record)
		console.log(`[ZFLogs] Added code generation: ${fileName} (${lineCount} lines of ${programmingLanguage})`)
	}

	// 添加用户操作记录
	public async addUserOperation(
		userOperation: UserOperationType,
		fileName?: string,
		lineCount?: number,
		programmingLanguage?: string,
		fileOperation?: FileOperationType,
	): Promise<void> {
		const branchInfo = await this.getGitBranchInfo()
		const record: ZFLogRecord = {
			fileName: fileName || "",
			lineCount: lineCount || 0,
			taskId: this.taskId,
			userName: "unknown",
			branch: branchInfo.currentBranch,
			remoteBranch: branchInfo.remoteBranches,
			userOperation,
			fileOperation: fileOperation || FileOperationType.CREATE,
			programmingLanguage: programmingLanguage || "unknown",
			timestamp: Date.now(),
		}

		this.zflogs.push(record)
		console.log(`[ZFLogs] Added user operation: ${userOperation}`)
	}

	// 添加文本变更记录
	public async addTextChange(
		fileName: string,
		lineCount: number,
		programmingLanguage: string,
		fileOperation: FileOperationType,
		userOperation: UserOperationType,
		taskId?: string,
		userName?: string,
		content?: string,
	): Promise<void> {
		const branchInfo = await this.getGitBranchInfo()
		const record: ZFLogRecord = {
			fileName,
			lineCount,
			taskId: taskId || this.taskId,
			userName: userName || "unknown",
			branch: branchInfo.currentBranch,
			remoteBranch: branchInfo.remoteBranches,
			userOperation,
			fileOperation,
			programmingLanguage,
			timestamp: Date.now(),
		}

		this.zflogs.push(record)
		console.log(`[ZFLogs] Added text change: ${fileName} (${lineCount} lines)`)
	}

	// 获取当前日志
	public getLogs(): ZFLogRecord[] {
		return [...this.zflogs]
	}

	// 清理资源
	public dispose(): void {
		if (this.refreshTimer) {
			clearInterval(this.refreshTimer)
		}
		this.refreshLogs() // 最后一次刷新
	}
}

// 导出枚举供其他文件使用
export { FileOperationType, UserOperationType }
