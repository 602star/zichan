import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

function runningPid(dataDir: string): number | null {
  const path = join(resolve(dataDir), 'server.pid');
  if (!existsSync(path)) return null;
  let pid: number;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown };
    pid = Number(value.pid);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('服务器 PID 文件无效，请确认服务已停止后删除 server.pid');
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('服务器 PID 文件损坏，请确认服务已停止后删除 server.pid');
    throw error;
  }
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') rmSync(path, { force: true });
    else if (code === 'EPERM') return pid;
    else throw error;
    return null;
  }
}

export function assertServerStopped(dataDir: string): void {
  const pid = runningPid(dataDir);
  if (pid) throw new Error(`同步服务器仍在运行（PID ${pid}），请先停止服务再执行维护命令`);
}
