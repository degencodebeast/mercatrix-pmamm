FROM node:24-alpine
WORKDIR /app
COPY keeper/package.json keeper/package-lock.json keeper/
RUN cd keeper && npm ci --omit=dev
COPY keeper/ keeper/
COPY ops/always-on/ ops/always-on/
# Fails the build if .dockerignore dropped any keeper module (the cycle loads most of them lazily).
RUN node -e "const fs=require('fs'),p=require('path');const walk=(d)=>fs.readdirSync(d,{withFileTypes:true}).flatMap((e)=>e.isDirectory()?walk(p.join(d,e.name)):e.name.endsWith('.cjs')?[p.join(d,e.name)]:[]);for(const f of [...walk('keeper/src'),'keeper/scripts/always-on-cycle.cjs','ops/always-on/server.cjs'])require('./'+f);console.log('modules ok')"
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "ops/always-on/supervisor.cjs"]
