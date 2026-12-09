import 'dotenv/config';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import express, {type Request as ExpressRequest, type Response as ExpressResponse} from 'express';
import {createServer as createViteServer} from 'vite';
import {GET as statusGet} from './landing/api/status.ts';
import {GET as publicConfigGet} from './landing/api/public-config.ts';
import {GET as plansGet} from './landing/api/plans.ts';
import {POST as checkoutPost} from './landing/api/checkout.ts';
import {POST as verifyPost} from './landing/api/verify.ts';
import {GET as subscriptionGet, POST as subscriptionPost} from './landing/api/subscription.ts';
import {POST as downloadPost} from './landing/api/download.ts';
import {GET as contactGet, POST as contactPost} from './landing/api/contact.ts';
import {POST as moolreWebhookPost} from './landing/api/webhooks/moolre.ts';
import {
  GET as smsSettingsGet,
  POST as smsSettingsPost,
  PUT as smsSettingsPut,
} from './landing/api/sms/settings.ts';
import {GET as smsHistoryGet} from './landing/api/sms/history.ts';
import {POST as smsTestPost} from './landing/api/sms/test.ts';
import {POST as smsShiftClosePost} from './landing/api/sms/shift-close.ts';
import {
  GET as smsScheduledGet,
  POST as smsScheduledPost,
} from './landing/api/sms/run-scheduled.ts';
import {POST as smsWebhookPost} from './landing/api/sms/webhook.ts';
import {POST as adminDeleteTenantPost} from './landing/api/admin/delete-tenant.ts';
import {POST as adminNotifyRegistrationPost} from './landing/api/admin/notify-registration.ts';
import {POST as adminNotifyApprovalPost} from './landing/api/admin/notify-approval.ts';
import {
  POST as posMomoTillSessionPost,
  DELETE as posMomoTillSessionDelete,
} from './landing/api/pos/momo/till-session.ts';
import {
  GET as posMomoSettingsGet,
  POST as posMomoSettingsPost,
  PUT as posMomoSettingsPut,
} from './landing/api/pos/momo/settings.ts';
import {POST as posMomoInitiatePost} from './landing/api/pos/momo/initiate.ts';
import {GET as posMomoStatusGet} from './landing/api/pos/momo/status.ts';
import {POST as posMomoCancelPost} from './landing/api/pos/momo/cancel.ts';
import {POST as posMomoWebhookPost} from './landing/api/pos/momo/webhook.ts';
import {POST as posProvisionStaffPost} from './landing/api/pos/provision-staff.ts';
import {POST as posExpenseQrTokenPost} from './landing/api/pos/expenses/qr-token.ts';
import {
  GET as posExpenseSubmitGet,
  POST as posExpenseSubmitPost,
} from './landing/api/pos/expenses/submit.ts';
import {GET as posExpenseListGet} from './landing/api/pos/expenses/list.ts';
import {apiError} from './landing/api/_lib/http.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const HOST = 'localhost';

function toWebRequest(req: ExpressRequest): Request {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    (typeof forwardedProto === 'string' ? forwardedProto.split(',')[0]?.trim() : undefined) ||
    req.protocol ||
    'http';
  const forwardedHost = req.headers['x-forwarded-host'];
  const host =
    (typeof forwardedHost === 'string' ? forwardedHost.split(',')[0]?.trim() : undefined) ||
    req.get('host') ||
    `localhost:${PORT}`;
  const url = `${proto}://${host}${req.originalUrl}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body =
    hasBody && Buffer.isBuffer(req.body) && req.body.length > 0 ? new Uint8Array(req.body) : undefined;

  return new Request(url, {method, headers, body});
}

async function sendWebResponse(res: ExpressResponse, webResponse: Response): Promise<void> {
  res.status(webResponse.status);
  webResponse.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const payload = Buffer.from(await webResponse.arrayBuffer());
  res.send(payload);
}

type WebHandler = (request: Request) => Response | Promise<Response>;

function adapt(handler: WebHandler) {
  return async (req: ExpressRequest, res: ExpressResponse) => {
    try {
      const webReq = toWebRequest(req);
      const webRes = await handler(webReq);
      await sendWebResponse(res, webRes);
    } catch (cause) {
      console.error(`server: unhandled API error on ${req.method} ${req.originalUrl}:`, cause);
      await sendWebResponse(res, apiError(500, 'internal_error', 'Unexpected server error.'));
    }
  };
}

async function start(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);

  // Preserve raw bytes on /api/* so Moolre HMAC-SHA256 webhook signatures
  // verify against the exact payload bytes while JSON routes also work cleanly.
  const apiRouter = express.Router();
  apiRouter.use(express.raw({type: '*/*', limit: '2mb'}));

  apiRouter.all('/status', adapt(statusGet));
  apiRouter.all('/public-config', adapt(publicConfigGet));
  apiRouter.all('/plans', adapt(plansGet));
  apiRouter.all('/checkout', adapt(checkoutPost));
  apiRouter.all('/verify', adapt(verifyPost));
  apiRouter.all('/subscription', (req, res) => {
    if (req.method.toUpperCase() === 'POST') return adapt(subscriptionPost)(req, res);
    return adapt(subscriptionGet)(req, res);
  });
  apiRouter.all('/download', adapt(downloadPost));
  apiRouter.all('/contact', (req, res) => {
    if (req.method.toUpperCase() === 'POST') return adapt(contactPost)(req, res);
    return adapt(contactGet)(req, res);
  });
  apiRouter.all('/webhooks/moolre', adapt(moolreWebhookPost));
  apiRouter.all('/sms/settings', (req, res) => {
    const method = req.method.toUpperCase();
    if (method === 'PUT') return adapt(smsSettingsPut)(req, res);
    if (method === 'POST') return adapt(smsSettingsPost)(req, res);
    return adapt(smsSettingsGet)(req, res);
  });
  apiRouter.all('/sms/history', adapt(smsHistoryGet));
  apiRouter.all('/sms/test', adapt(smsTestPost));
  apiRouter.all('/sms/shift-close', adapt(smsShiftClosePost));
  apiRouter.all('/sms/run-scheduled', (req, res) => {
    if (req.method.toUpperCase() === 'POST') return adapt(smsScheduledPost)(req, res);
    return adapt(smsScheduledGet)(req, res);
  });
  apiRouter.all('/cron/sms-reports', (req, res) => {
    if (req.method.toUpperCase() === 'POST') return adapt(smsScheduledPost)(req, res);
    return adapt(smsScheduledGet)(req, res);
  });
  apiRouter.all('/sms/webhook', adapt(smsWebhookPost));
  apiRouter.all('/admin/delete-tenant', adapt(adminDeleteTenantPost));
  apiRouter.all('/admin/notify-registration', adapt(adminNotifyRegistrationPost));
  apiRouter.all('/admin/notify-approval', adapt(adminNotifyApprovalPost));
  apiRouter.all('/pos/momo/till-session', (req, res) => {
    if (req.method.toUpperCase() === 'DELETE') return adapt(posMomoTillSessionDelete)(req, res);
    return adapt(posMomoTillSessionPost)(req, res);
  });
  apiRouter.all('/pos/momo/settings', (req, res) => {
    const method = req.method.toUpperCase();
    if (method === 'PUT') return adapt(posMomoSettingsPut)(req, res);
    if (method === 'POST') return adapt(posMomoSettingsPost)(req, res);
    return adapt(posMomoSettingsGet)(req, res);
  });
  apiRouter.all('/pos/momo/initiate', adapt(posMomoInitiatePost));
  apiRouter.all('/pos/momo/status', adapt(posMomoStatusGet));
  apiRouter.all('/pos/momo/cancel', adapt(posMomoCancelPost));
  apiRouter.all('/pos/momo/webhook', adapt(posMomoWebhookPost));
  apiRouter.all('/pos/provision-staff', adapt(posProvisionStaffPost));
  apiRouter.all('/pos/expenses/qr-token', adapt(posExpenseQrTokenPost));
  apiRouter.all('/pos/expenses/submit', (req, res) => {
    if (req.method.toUpperCase() === 'POST') return adapt(posExpenseSubmitPost)(req, res);
    return adapt(posExpenseSubmitGet)(req, res);
  });
  apiRouter.all('/pos/expenses/list', adapt(posExpenseListGet));
  apiRouter.use((_req, res) => {
    void sendWebResponse(res, apiError(404, 'not_found', 'API endpoint not found.'));
  });

  app.use('/api', apiRouter);

  app.get('/sw.js', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`SamTill server listening on http://${HOST}:${PORT}`);
  });
}

void start();
