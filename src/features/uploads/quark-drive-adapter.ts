import {setTimeout as sleep} from 'node:timers/promises';
import {createQuarkAdapter} from './quark-adapter';
import type {ShareAdapter} from './drive-adapter';

export function createQuarkShareAdapter(adapter = createQuarkAdapter()): ShareAdapter {
  return {
    provider: 'quark', requiresConnection: true,
    shareToken: adapter.shareToken,
    directory: adapter.directory,
    async download(share, token, credential, entry, context) {
      if (!context) throw Error('invalid_request');
      const {checkpoint, isOwner, signal, live, save} = context;
      if (isOwner) checkpoint.savedId = entry.id;
      if (!checkpoint.savedId) {
        if (!checkpoint.folderId) {
          const root = await adapter.findFolder(credential, '速刷导入') ?? await adapter.createFolder(credential, '速刷导入');
          checkpoint.folderId = await adapter.findFolder(credential, context.taskId, root) ?? await adapter.createFolder(credential, context.taskId, root);
          await save();
        }
        const saved = (await adapter.ownFiles(credential, checkpoint.folderId))?.find(row => row.file_name === entry.name && Number(row.size) === entry.size && !row.dir);
        if (saved) checkpoint.savedId = saved.fid;
        else {
          if (!checkpoint.transferStarted) {
            checkpoint.transferStarted = true;
            await save();
            try { checkpoint.transferId = await adapter.save(share, token, entry, credential, checkpoint.folderId); }
            catch (error) {
              if (error instanceof Error && ['drive_capacity_exceeded', 'drive_code_invalid', 'drive_share_expired', 'drive_login_expired', 'drive_restricted'].includes(error.message)) { checkpoint.transferStarted = false; await save(); }
              throw error;
            }
            await save();
          }
          if (!checkpoint.transferId) throw Error('drive_transfer_pending');
          let completed = false;
          for (let attempt = 0; attempt < 60; attempt++) {
            await live();
            const task = await adapter.task(credential, checkpoint.transferId);
            if (task.status === 2) { checkpoint.savedId = task.save_as?.save_as_top_fids?.[0]; completed = true; break; }
            if (task.status === 3) { checkpoint.transferStarted = false; delete checkpoint.transferId; await save(); throw Error('drive_restricted'); }
            await sleep(2000, undefined, {signal});
          }
          if (!completed) throw Error('drive_transfer_pending');
          if (!checkpoint.savedId) checkpoint.savedId = (await adapter.ownFiles(credential, checkpoint.folderId))?.find(row => row.file_name === entry.name && Number(row.size) === entry.size)?.fid;
        }
        if (!checkpoint.savedId) throw Error('drive_transfer_pending');
        await save();
      }
      return {url: await adapter.downloadUrl(credential, checkpoint.savedId), headers: {cookie: credential, referer: 'https://pan.quark.cn/'}, credentialHosts: ['quark.cn']};
    },
  };
}
