export function uploadErrorMessage(cause:unknown){
 const message=cause instanceof Error?cause.message:'';
 return /[\u4e00-\u9fff]/.test(message)?message:'文件传输未完成，请检查网络后重试。已创建的学习内容会继续使用。';
}
