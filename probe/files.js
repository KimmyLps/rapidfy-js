const fs=require('fs'),path=require('path'),http=require('http'),os=require('os');
const r=require('..');const dir=path.join(process.argv[2]||os.tmpdir(),'probe-static');fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'page.html'),'page');
console.log(dir);
const app=r();app.use(r.static(dir));app.get('/send/:name',(q,s)=>s.sendFile(q.params.name,{root:dir}));
const s=app.listen(0,'127.0.0.1',async()=>{for(const u of ['/page.html','/PAGE.HTML','/NUL','/CON','/nul.txt','/COM1','/aux','/a%3Fb','/a%3Ab.txt','/a%2A','/%3C%3E.html','/C:/Windows/win.ini','/C%3A','/send/a%3Fb','/%5C%5Cserver','/x%7Cy.js']){
 const res=await new Promise((ok)=>{const q=http.get({port:s.address().port,path:u},(a)=>{let b='';a.on('data',d=>b+=d);a.on('end',()=>ok(a.statusCode+' '+a.headers['content-type']+' '+b.replace(/\s+/g,' ').slice(0,90)))});q.on('error',e=>ok(e.message));q.setTimeout(4000,()=>{q.destroy(new Error('HANGS'))})});
 console.log(u.padEnd(24),res);}process.exit()});
