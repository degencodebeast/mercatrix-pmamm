FROM node:24-alpine
WORKDIR /app
COPY keeper/package.json keeper/package-lock.json keeper/
RUN cd keeper && npm ci --omit=dev
COPY keeper/ keeper/
COPY ops/always-on/ ops/always-on/
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "ops/always-on/supervisor.cjs"]
