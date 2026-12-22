import { inlineAnswer } from "./ask-inline-answer.js";
// Lease ownership is checked by the repository on every terminal write.
export async function processAskRun(run, dependencies) {
  try {
    const check = async (result) => {
      const context = await dependencies.currentContext(run.ownerId);
      if (!context?.actor || context.actor.id !== run.ownerId) {
        const error = new Error('Access is no longer available.');
        error.code = 'ASK_ACCESS_REVOKED';
        throw error;
      }
      await dependencies.authorize(run, context, result);
      return context;
    };
    const context = await check();
    const result = await dependencies.interpret(run, context);
    await check(result);
    const answer = inlineAnswer(result, run.text);
    await dependencies.finish(run.id, run.leaseToken, answer?.text ? { ...result, text: answer.text } : result);
  } catch (error) {
    const revoked = error?.code === 'ASK_ACCESS_REVOKED' || error?.statusCode === 403 || error?.statusCode === 404;
    await dependencies.fail(run.id, run.leaseToken, revoked
      ? { code: 'ASK_ACCESS_REVOKED', message: 'Access is no longer available.' }
      : { code: error?.code || 'ASK_UNAVAILABLE', message: error?.code==='ASK_PROVIDER_CONFIGURATION' ? 'Ask needs an admin to check its setup.' : ['ASK_TIME_LIMIT','ASK_RESULT_TOO_LARGE'].includes(error?.code) ? 'This report is too broad or took too long. Narrow the dates or locations and try again.' : 'Ask could not complete this request. Please try again.' });
  }
}

// A single in-process poller handles one run at a time; the database lease
// provides exclusion and crash recovery across processes.
export function startAskWorker(dependencies, intervalMs = 2000) {
  let stopped = false;
  let timer;
  async function poll() {
    if (stopped) return;
    try {
      const run = await dependencies.claim();
      if (run) await processAskRun(run, dependencies);
    } catch (error) {
      dependencies.onError?.(error);
    } finally {
      if (!stopped) {
        timer = setTimeout(poll, intervalMs);
        timer.unref?.();
      }
    }
  }
  timer = setTimeout(poll, 0);
  timer.unref?.();
  return () => { stopped = true; clearTimeout(timer); };
}
