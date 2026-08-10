import { createServer } from "node:http";

const points = [];

function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

const embedding = createServer(async (request, response) => {
  if (request.url === "/v1/models" && request.method === "GET") {
    json(response, 200, { data: [{ id: "manual-preview-embedding" }] });
    return;
  }
  if (request.url === "/v1/embeddings" && request.method === "POST") {
    const input = await body(request);
    const texts = Array.isArray(input.input) ? input.input : [];
    json(response, 200, { data: texts.map((text, index) => ({ index, embedding: [1, String(text).length % 17 / 17] })) });
    return;
  }
  json(response, 404, { error: "not_found" });
});

const vector = createServer(async (request, response) => {
  if (request.method === "PUT" && request.url?.startsWith("/collections/") && request.url.endsWith("/points?wait=true")) {
    const input = await body(request);
    for (const point of Array.isArray(input.points) ? input.points : []) {
      const existing = points.findIndex((item) => item.id === point.id);
      if (existing >= 0) points[existing] = point;
      else points.push(point);
    }
    json(response, 200, { result: true });
    return;
  }
  if (request.method === "PUT" && request.url?.startsWith("/collections/")) {
    json(response, 200, { result: true });
    return;
  }
  if (request.method === "POST" && request.url?.includes("/points/search")) {
    const input = await body(request);
    const workId = input.filter?.must?.find((item) => item.key === "workId")?.match?.value;
    const matches = points
      .filter((point) => !workId || point.payload?.workId === workId)
      .slice(0, Number(input.limit) || 8)
      .map((point, index) => ({ id: point.id, score: Math.max(0.5, 0.98 - index * 0.03), payload: point.payload }));
    json(response, 200, { result: matches });
    return;
  }
  json(response, 404, { error: "not_found" });
});

embedding.listen(16333, "127.0.0.1", () => console.log("manual embedding mock listening on 16333"));
vector.listen(16334, "127.0.0.1", () => console.log("manual vector mock listening on 16334"));
process.on("SIGTERM", () => { embedding.close(); vector.close(); process.exit(0); });
process.on("SIGINT", () => { embedding.close(); vector.close(); process.exit(0); });
