import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export async function acquirePaperLock(statePath, owner) {
  const path = `${statePath}.lock`;
  const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let created;
  if (owner) {
    try {
      created = await open(path, flags | constants.O_EXCL, 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const file = created ?? await open(path, flags, 0o600);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Путь блокировки должен вести к обычному файлу');
    // Descriptor 3 is a duplicate of the parent's open file description, which retains the kernel lock.
    const result = spawnSync('flock', ['-n', '-E', '75', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', file.fd], encoding: 'utf8',
    });
    if (result.error) {
      if (result.error.code === 'ENOENT') throw new Error('Для запуска требуется flock из util-linux');
      throw result.error;
    }
    if (result.status === 75) throw new Error('Этот файл состояния уже используется другим процессом');
    if (result.status !== 0) throw new Error(`Не удалось заблокировать состояние: ${result.stderr.trim()}`);
    if (created) await file.chown(owner.uid, owner.gid);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}
