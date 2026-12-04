import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

// The parent retains the kernel lock on its open file description after flock exits.
function tryLock(file) {
  const result = spawnSync('flock', ['-n', '-E', '75', '3'], {
    stdio: ['ignore', 'ignore', 'pipe', file.fd], encoding: 'utf8',
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new Error('Для запуска требуется flock из util-linux');
    throw result.error;
  }
  if (result.status !== 0 && result.status !== 75) {
    throw new Error(`Не удалось заблокировать состояние: ${result.stderr.trim()}`);
  }
  return result.status === 0;
}

export async function probePaperLock(statePath) {
  let file;
  try {
    file = await open(`${statePath}.lock`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) return 'unavailable';
    return tryLock(file) ? 'released' : 'held';
  } catch (error) {
    return error.code === 'ENOENT' ? 'released' : 'unavailable';
  } finally {
    await file?.close();
  }
}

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
    if (!tryLock(file)) throw new Error('Этот файл состояния уже используется другим процессом');
    if (created) await file.chown(owner.uid, owner.gid);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}
