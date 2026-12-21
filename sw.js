// Fam Studio · service worker
// Solo cachea peticiones GET del propio origen. Nunca toca version.json.
// Lo que lleva ?v= (shell.js, app.js, data.enc, img.enc, prod.enc) es inmutable y se sirve de la caché: la primera vez se guarda
// (la página también lo guarda al terminar de descargarlo, porque en la primera visita este worker aún no controla la página)
// y al llegar una versión nueva se borra la anterior. Las fotos (f/<n>.bin, pedidas por rango) NO pasan por aquí: el worker no toca ni guarda esas
// respuestas (206 no se puede guardar y Safari se queja si se reescriben); la página las guarda foto a foto en esta misma caché (src/fotos.js). La página y los iconos van primero a la red, con un tiempo máximo:
// si la red no contesta (cobertura mala o sin conexión) se usa lo guardado.
const C="fs-cache-3";
const ESPERA=4000;
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil((async()=>{
  for(const k of await caches.keys())if(k!==C)await caches.delete(k); // purga versiones antiguas
  // y, dentro de la caché actual, lo guardado de una versión vieja (las fotos que ya no se vuelven a abrir)
  try{
    const r=await fetch("version.json?t="+Date.now(),{cache:"no-store"}),j=r.ok?await r.json():null;
    if(j&&typeof j.v==="string"){const c=await caches.open(C);for(const k of await c.keys()){const ku=new URL(k.url);if(ku.searchParams.has("v")&&ku.searchParams.get("v")!==j.v)await c.delete(k)}}
  }catch(err){}
  await self.clients.claim();
})()));
async function redPrimero(e,req,key){
  const c=await caches.open(C);
  // la página se pide siempre revalidando: sin esto, con la caché normal del navegador (GitHub Pages da 10 minutos) podría llegar un index.html viejo que pide el shell.js de la versión anterior
  const red=(req.mode==="navigate"?fetch(req.url,{cache:"no-cache"}):fetch(req)).then(r=>{if(r.ok)e.waitUntil(c.put(key,r.clone()));return r});
  red.catch(()=>{});
  const tope=new Promise(ok=>setTimeout(()=>ok(null),ESPERA));
  const r=await Promise.race([red.catch(()=>null),tope]);
  if(r)return r;
  const hit=await c.match(key);
  if(hit)return hit;
  return red; // sin copia guardada: se espera a la red
}
// admin.enc (contenido del equipo): siempre se pide a la red sin caché y sin tope de espera, para no servir uno viejo en una red lenta;
// la copia guardada solo se usa si la red falla del todo (sin conexión).
async function adminEnc(e,req){
  const c=await caches.open(C),key=new URL(req.url).origin+new URL(req.url).pathname;
  try{
    const r=await fetch(req.url,{cache:"no-store"});
    if(r.ok)e.waitUntil(c.put(key,r.clone()));else if(r.status===404)e.waitUntil(c.delete(key));
    return r;
  }catch(err){const hit=await c.match(key);if(hit)return hit;throw err}
}
async function cachePrimero(e,req,u){
  const c=await caches.open(C);
  const hit=await c.match(req);if(hit)return hit;
  const r=await fetch(req);
  if(r.ok){
    // se devuelve ya (la página va leyendo y enseña el progreso) y se guarda por detrás
    const copia=r.clone();
    e.waitUntil((async()=>{
      await c.put(req,copia);
      for(const k of await c.keys()){const ku=new URL(k.url);if(ku.pathname===u.pathname&&ku.search!==u.search)await c.delete(k)}
    })());
  }
  return r;
}
// Vídeos de tutorial (videos/<clave>.mp4?v=<versión>): nunca se descargan por adelantado. La primera vez que alguien los reproduce van directos a la red
// (con rangos) y, por detrás, se guardan enteros en la caché; a partir de ahí se sirven de la caché, también por rangos (el navegador los pide así).
const VIDEO_PEND=new Set();
async function video(e,req,u){
  const c=await caches.open(C),key=u.href,hit=await c.match(key);
  if(hit){
    const rg=req.headers.get("range");if(!rg)return hit;
    const b=await hit.blob(),m=/bytes=(\d*)-(\d*)/.exec(rg);
    let a=m&&m[1]?+m[1]:0,z=m&&m[2]?+m[2]:b.size-1;
    if(!m||a>=b.size)return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+b.size}});
    z=Math.min(z,b.size-1);
    return new Response(b.slice(a,z+1),{status:206,headers:{"Content-Type":"video/mp4","Content-Range":"bytes "+a+"-"+z+"/"+b.size,"Content-Length":String(z-a+1),"Accept-Ranges":"bytes"}});
  }
  if(!VIDEO_PEND.has(key)){VIDEO_PEND.add(key);e.waitUntil((async()=>{try{const r=await fetch(key);if(r.ok&&r.status===200)await c.put(key,r)}catch(err){}VIDEO_PEND.delete(key)})())}
  return fetch(req);
}
self.addEventListener("fetch",e=>{
  const req=e.request;
  if(req.method!=="GET")return;
  const u=new URL(req.url);
  if(u.origin!==location.origin)return;
  if(u.pathname.endsWith("/version.json"))return;
  if(u.pathname.endsWith("/admin.enc")){e.respondWith(adminEnc(e,req));return}   // contenido publicado aparte: siempre de la red; solo si no hay red, la última copia
  if(/\/videos\/[a-z_]+\.mp4$/.test(u.pathname)){e.respondWith(video(e,req,u));return}   // tutoriales en vídeo: no se precachean; se guardan enteros al verlos
  if(req.headers.has("range")||/\/f\/\d+\.bin$/.test(u.pathname))return;   // peticiones de rango y archivos de fotos: directas a la red
  if(req.mode==="navigate"||!u.searchParams.has("v")){
    e.respondWith(redPrimero(e,req,req.mode==="navigate"?u.origin+u.pathname:req));
    return;
  }
  e.respondWith(cachePrimero(e,req,u));
});
