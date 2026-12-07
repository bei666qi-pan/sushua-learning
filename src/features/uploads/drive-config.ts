import {isFeatureEnabled, type FeatureFlagName} from '@/lib/feature-flags';
import type {DriveProvider} from './cloud-drive-link';
import {driveOAuthConfigured, isOAuthProvider} from './drive-oauth';

const flags: Record<DriveProvider, FeatureFlagName> = {
  quark: 'quark_web_import', baidu: 'baidu_share_import', aliyun: 'aliyun_share_import', pan123: 'pan123_share_import',
  google: 'google_drive_import', onedrive: 'onedrive_import', dropbox: 'dropbox_import',
};
export function driveImportEnabled(provider: DriveProvider) {
  return isFeatureEnabled(flags[provider]);
}
export function driveImportConfigured(provider: DriveProvider) {
  if (provider === 'onedrive') return driveOAuthConfigured(provider);
  return true;
}
export function driveLoginMethod(provider: DriveProvider) {
  if (provider === 'quark') return 'mobile' as const;
  if (isOAuthProvider(provider)) return driveOAuthConfigured(provider) ? 'oauth' as const : null;
  return 'qr' as const;
}
