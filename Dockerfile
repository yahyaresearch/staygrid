FROM node:24-alpine

WORKDIR /app
COPY package.json tsconfig.json ./
COPY migrations ./migrations
COPY src ./src
COPY tests ./tests

CMD ["node", "--test", "tests/staygrid.test.ts"]

