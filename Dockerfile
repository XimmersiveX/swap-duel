# The game server as one image: builds the game into dist/ and the server into dist-server/, which serves it
# and the matches at /ws on port 8787. compose.yml runs it (README: "Run your own server").
FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
# Typecheck plus the production build, so a broken commit fails here and the running game stays up.
RUN npm run build

# Where the rooms file lives (a volume in compose.yml); owned by node, who runs the server.
RUN mkdir /data && chown node /data
ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0
EXPOSE 8787
USER node
CMD ["node", "dist-server/index.js"]
