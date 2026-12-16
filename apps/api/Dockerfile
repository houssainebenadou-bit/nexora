FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npx prisma generate && npm run build
EXPOSE 4000
# Apply committed migrations, seed the demo data (idempotent), then serve.
CMD ["sh", "-c", "npx prisma migrate deploy && npx prisma db seed && node dist/main"]
