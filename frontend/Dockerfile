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
COPY frontend/src/styles.css ../frontend/src/styles.css
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY --from=react-build /workspace/frontend-react/dist /usr/share/nginx/html/react
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
