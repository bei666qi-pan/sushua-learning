type PasswordAPI={verifyPassword(input:{headers:Headers;body:{password:string}}):Promise<{status:boolean}>};

/** Keep provider failures distinct from an incorrect password. */
export async function verifyDeletionPassword(api:PasswordAPI,headers:Headers,password:string):Promise<boolean>{
 try{return (await api.verifyPassword({headers,body:{password}})).status===true;}
 catch(error){
  if(error&&typeof error==='object'&&'body' in error&&typeof error.body==='object'&&error.body&&'code' in error.body&&error.body.code==='INVALID_PASSWORD')return false;
  throw error;
 }
}
