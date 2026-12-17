import { Router, type IRouter } from "express";
import { GetMeshNodesQueryParams, GetMeshNodesResponse } from "@workspace/api-zod";
import { getCoreScopeNodesCached, UpstreamError } from "../lib/corescope";

const router: IRouter = Router();

router.get("/nodes", async (req, res) => {
  const rawForce = req.query["force"];
  const forceParsed =
    rawForce === "true" || rawForce === "1"
      ? true
      : rawForce === "false" || rawForce === "0" || rawForce === undefined
        ? false
        : undefined;

  const queryCheck = GetMeshNodesQueryParams.safeParse({
    force: forceParsed,
  });

  if (!queryCheck.success) {
    res.status(400).json({
      error: "Invalid query parameter: force must be a boolean.",
      code: "INVALID_QUERY",
      retryAfterSec: null,
    });
    return;
  }

  try {
    const payload = await getCoreScopeNodesCached({
      force: queryCheck.data.force === true,
    });
    const validated = GetMeshNodesResponse.parse(payload);
    res.setHeader("Cache-Control", "no-store");
    res.json(validated);
  } catch (err) {
    if (err instanceof UpstreamError) {
      req.log.warn(
        { code: err.code, statusCode: err.statusCode, retryAfterSec: err.retryAfterSec },
        err.message,
      );
      if (err.retryAfterSec !== null) {
        res.setHeader("Retry-After", String(err.retryAfterSec));
      }
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        retryAfterSec: err.retryAfterSec,
      });
      return;
    }

    req.log.error({ err }, "Unexpected error serving /api/nodes");
    res.status(502).json({
      error: "Unexpected error while loading node data from CoreScope.",
      code: "UPSTREAM_UNEXPECTED_ERROR",
      retryAfterSec: null,
    });
  }
});

export default router;
