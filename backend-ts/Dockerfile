FROM node:22-alpine AS build
WORKDIR /workspace/backend-ts
COPY backend-ts/package*.json ./
RUN npm ci
COPY backend-ts/ .
COPY frontend-react/src/api/schema.d.ts /workspace/frontend-react/src/api/schema.d.ts
COPY backend/app/data/minecraft/ /workspace/backend/app/data/minecraft/
RUN npm run build && npm prune --omit=dev

FROM eclipse-temurin:25-jdk-alpine AS java
FROM node:22-alpine
COPY --from=java /opt/java/openjdk /opt/java/openjdk
RUN apk add --no-cache python3 py3-pip libstdc++ zlib fontconfig \
 && python3 -m venv /opt/catalog \
 && /opt/catalog/bin/pip install --no-cache-dir 'pydantic>=2.9,<3' \
 && mkdir /version-data && chown node:node /version-data
ENV PATH=/opt/catalog/bin:/opt/java/openjdk/bin:$PATH JAVA_HOME=/opt/java/openjdk
COPY tools/version-data/ /tools/version-data/
COPY backend/app/import_version_data.py backend/app/enrich_version_data.py backend/app/import_rendered_icons.py /backend/app/
COPY backend/app/services/minecraft_commands.py backend/app/services/version_data_service.py /backend/app/services/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /workspace/backend-ts/package.json ./
COPY --from=build /workspace/backend-ts/node_modules ./node_modules
COPY --from=build /workspace/backend-ts/dist ./dist
COPY --from=build /workspace/backend/app/data/minecraft /backend/app/data/minecraft
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
