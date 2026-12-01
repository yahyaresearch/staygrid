FROM node:24-alpine

WORKDIR /app
COPY package.json tsconfig.json ./
COPY migrations ./migrations
COPY supabase ./supabase
COPY src ./src
COPY frontend ./frontend
COPY electron ./electron
COPY tests ./tests

EXPOSE 3000

CMD ["node", "src/run.ts"]
