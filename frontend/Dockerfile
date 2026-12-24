FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ .
ENV VITE_API_BASE_URL=/api/v1
RUN npm run build

FROM node:22-alpine AS react-build
WORKDIR /workspace/frontend-react
COPY frontend-react/package.json frontend-react/package-lock.json ./
RUN npm ci
COPY frontend-react/ .
COPY shared/item-core/ ../shared/item-core/
COPY frontend/src/styles.css ../frontend/src/styles.css
COPY backend/app/data/minecraft/26.3/items.json ../backend/app/data/minecraft/26.3/items.json
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
ENV API_UPSTREAM=backend-ts:3000 NGINX_ENVSUBST_FILTER='^API_UPSTREAM$'
COPY --from=build /app/dist /usr/share/nginx/html
COPY --from=react-build /workspace/frontend-react/dist /usr/share/nginx/html/react
COPY --chmod=644 frontend/nginx.conf /etc/nginx/templates/default.conf.template
USER root
RUN chmod 755 /etc/nginx/templates
USER 101
EXPOSE 8080
