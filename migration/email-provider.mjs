// Provider errors are deliberately not exposed: SMTP error objects may include
// addresses, message bodies and credentials. No development-code fallback.
export function configuredEmail(env=process.env){
 if(!env.SMTP_HOST||!env.SMTP_FROM||!env.SMTP_USER||!env.SMTP_PASS)return undefined;
 const port=Number(env.SMTP_PORT||465);if(![465,587,1127,1126].includes(port))throw new Error('SMTP must use TLS');
 return async({email,code,expiresIn})=>{
  const {default:nodemailer}=await import('nodemailer');
  const transport=nodemailer.createTransport({host:env.SMTP_HOST,port,secure:port===465||port===1127,requireTLS:true,auth:{user:env.SMTP_USER,pass:env.SMTP_PASS},tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},connectionTimeout:10000,socketTimeout:15000,greetingTimeout:10000,logger:false,debug:false});
  try{await transport.sendMail({from:env.SMTP_FROM,to:email,subject:'Код входа в Сад звука',text:`Ваш код входа: ${code}\nДействует ${Math.floor(expiresIn/60)} минут. Если вы не запрашивали вход, не сообщайте этот код.`});}finally{transport.close();}
 };
}
