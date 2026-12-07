import {redirect} from 'next/navigation';
export default async function LegacyUploadPage({searchParams}:{searchParams:Promise<{workspace?:string}>}){
 const {workspace}=await searchParams;
 redirect(workspace?`/upload?workspace=${encodeURIComponent(workspace)}`:'/upload');
}
