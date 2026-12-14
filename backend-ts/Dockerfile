FROM node:22-alpine AS build
WORKDIR /workspace/backend-ts
COPY backend-ts/package*.json ./
RUN npm ci
COPY backend-ts/ .
COPY frontend-react/src/api/schema.d.ts /workspace/frontend-react/src/api/schema.d.ts
COPY backend/app/data/minecraft/ /workspace/backend/app/data/minecraft/
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /workspace/backend-ts/package.json ./
COPY --from=build /workspace/backend-ts/node_modules ./node_modules
COPY --from=build /workspace/backend-ts/dist ./dist
COPY --from=build /workspace/backend/app/data/minecraft /backend/app/data/minecraft
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
