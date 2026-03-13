const { execSync } = require('child_process');

const DEFAULT_API_ENDPOINT =
  'https://ecom.meishi.test.sankuai.com/nest-meishi/api/repo/saveTsReport';

// 兼容 Node18+ 和 Node18- 的 fetch
let fetchFn;
try {
  fetchFn = global.fetch || require('node-fetch');
} catch (e) {
  fetchFn = null;
}

let gitInfo = null;

/**
 * 获取 Git 仓库和分支信息，带缓存
 * @returns {{repo: string, branch: string, reporter_mis?: string}}
 */
function getGitInfo() {
  if (gitInfo) return gitInfo;

  let repo = 'unknown';
  let branch = 'unknown';
  let reporter_mis;

  try {
    repo = execSync('git config --get remote.origin.url', { stdio: 'pipe' })
      .toString()
      .trim();
  } catch (e) {}

  try {
    branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: 'pipe' })
      .toString()
      .trim();
  } catch (e) {}

  try {
    reporter_mis = execSync('git config --global user.name', { stdio: 'pipe' })
      .toString()
      .trim();
    if (!reporter_mis) reporter_mis = undefined;
  } catch (e) {}

  gitInfo = { repo, branch, reporter_mis };
  return gitInfo;
}

function getApiEndpoint() {
  return process.env.LINT_REPORT_API_ENDPOINT || DEFAULT_API_ENDPOINT;
}

/**
 * 异步上报事件（静默失败，不影响主流程）
 * @param {Record<string, any>} payload
 */
function reportEvent(payload) {
  if (!fetchFn) return Promise.resolve();

  return Promise.resolve(
    fetchFn(getApiEndpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    }),
  ).catch(() => {});
}

/**
 * 上报拦截到的 TS类型 错误信息
 * @param {{ruleId: string, info: string, errorLocation: string}} issueInfo
 */
function reportTscErrors(issueInfo) {
  const { repo, branch, reporter_mis } = getGitInfo();
  const payload = {
    repo,
    branch,
    error_location: issueInfo.errorLocation,
    rule_id: issueInfo.ruleId,
    info: issueInfo.info,
  };

  if (reporter_mis) payload.reporter_mis = reporter_mis;

  return reportEvent(payload);
}

module.exports = {
  getGitInfo,
  reportEvent,
  reportTscErrors,
};

