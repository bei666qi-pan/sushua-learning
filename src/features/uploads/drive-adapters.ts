import type {DriveProvider} from './cloud-drive-link';
import type {ShareAdapter} from './drive-adapter';
import {createQuarkAdapter} from './quark-adapter';
import {createQuarkShareAdapter} from './quark-drive-adapter';
import {createAliyunDriveAdapter, createBaiduDriveAdapter, createPan123Adapter} from './chinese-drive-adapters';
import {createDropboxAdapter, createGoogleDriveAdapter, createOneDriveAdapter} from './international-drive-adapters';

export function createShareAdapter(provider: DriveProvider, quark = createQuarkAdapter(), fetcher: typeof fetch = fetch): ShareAdapter {
  switch (provider) {
    case 'quark': return createQuarkShareAdapter(quark);
    case 'baidu': return createBaiduDriveAdapter(fetcher);
    case 'aliyun': return createAliyunDriveAdapter(fetcher);
    case 'pan123': return createPan123Adapter(fetcher);
    case 'google': return createGoogleDriveAdapter(fetcher);
    case 'onedrive': return createOneDriveAdapter(fetcher);
    case 'dropbox': return createDropboxAdapter(fetcher);
  }
}
