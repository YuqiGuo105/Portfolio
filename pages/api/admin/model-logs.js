import { forwardJson, methodGuard, requireAdminUser } from "../../../src/lib/agentServiceProxy";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!methodGuard(req, res, ["GET"])) return;
  const auth = await requireAdminUser(req, res);
  if (!auth) return;

  const params = new URLSearchParams();
  for (const key of ["source", "hours", "status", "runId", "q", "before", "beforeId"]) {
    const value = req.query[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > 100) {
      return res.status(400).json({ message: "Invalid model log filter." });
    }
    params.set(key, value);
  }
  await forwardJson(req, res, {
    path: `/api/admin/model-logs?${params}`,
    method: "GET",
    timeoutMs: 15000,
    auth,
  });
}
