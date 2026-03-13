#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const chalk = require("chalk");
/**
 * 优先使用项目（cwd）安装的 typescript，确保诊断与项目 tsc 一致；
 * 找不到时回退到本工具自带的 typescript（作为兜底）。
 */
function loadTypeScript() {
  const cwd = process.cwd();

  // 1) Try resolve from project root (cwd)
  try {
    const tsPath = require.resolve("typescript", { paths: [cwd] });
    return { ts: require(tsPath), source: `project:${tsPath}` };
  } catch (e) {}

  // 2) Fallback to bundled dependency
  try {
    const tsPath = require.resolve("typescript", { paths: [__dirname] });
    return { ts: require(tsPath), source: `bundled:${tsPath}` };
  } catch (e) {}

  throw new Error(
    [
      "未找到 TypeScript 依赖。",
      "请在项目中安装 typescript（推荐）：",
      "  npm i -D typescript",
      "或确保本工具的依赖安装完整后重试。",
    ].join("\n"),
  );
}

const { ts, source: tsSource } = loadTypeScript();
const { reportTscErrors } = require("./utils/analytics");

/**
 * 生成用于上报的ts错误位置：.../.../xx.ts:行:列
 */
function buildErrorLocation(filePath, line = 0, column = 0) {
  if (!filePath || filePath === 'unknown') return `unknown:${line}:${column}`;
  // 对绝对路径做 cwd 相对化，与终端输出一致
  const relativeFilePath = path.relative(process.cwd(), filePath);
  // 统一使用 '/' 分隔符，方便数据上报
  const normalizedRelativeFilePath = relativeFilePath.split(path.sep).join('/');
  return `${normalizedRelativeFilePath}:${line}:${column}`;
}

/**
 * 递归扫描指定目录下的 TypeScript 文件
 * @param {string} dirPath - 目录路径
 * @param {string[]} arrayOfFiles - 结果累加数组
 * @returns {string[]} - 文件路径列表
 */
function getAllTsFiles(dirPath, arrayOfFiles = []) {
  // 1. 检查目录是否存在
  if (!fs.existsSync(dirPath)) {
    return arrayOfFiles;
  }

  // 2. 同步读取目录下的所有文件
  const files = fs.readdirSync(dirPath);

  // 3. 遍历文件
  files.forEach(function(file) {
    const fullPath = path.join(dirPath, file);
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (e) {
      return; // 忽略无法访问的文件
    }
    if (stat.isDirectory()) {
      // 忽略特定目录
      if (file !== 'node_modules' && file !== 'dist' && file !== 'build' && file !== '.git' && !file.startsWith('.')) {
        getAllTsFiles(fullPath, arrayOfFiles);
      }
    } else {
      // 匹配 .ts 和 .tsx，排除 .d.ts 和测试文件
      if (
        (file.endsWith('.ts') || file.endsWith('.tsx')) && 
        !file.endsWith('.d.ts') && 
        !file.includes('.spec.') && 
        !file.includes('.test.')
      ) {
        arrayOfFiles.push(fullPath);
      }
    }
  });

  return arrayOfFiles;
}

/**
 * 从指定的文件路径开始，逐级向上查找最近的 tsconfig.json 文件。
 * @param {string} filePath - 起始文件路径。
 * @returns {string | null} - tsconfig.json 的完整路径，如果找不到则返回 null。
 */
function findTsConfigPath(filePath) {
  // 从文件所在目录开始
  let dir = path.dirname(path.resolve(filePath));
  // 循环向上查找，直到根目录
  while (dir !== path.resolve(dir, '..')) {
    const tsConfigPath = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(tsConfigPath)) {
      return tsConfigPath; // 找到后立即返回
    }
    dir = path.resolve(dir, '..'); // 移动到父目录
  }
  return null; // 未找到
}

/**
 * 针对一组共享同一个 tsconfig.json 的文件，运行 TypeScript 编译器进行类型检查。
 * 优点：极大提升检查速度，只需要读取一次 tsconfig.json 文件，然后就可以批量检查多个文件～
 * @param {string} tsconfigPath - tsconfig.json 的路径。
 * @param {string[]} files - 需要检查的文件列表。
 * @returns {number} - 返回诊断信息的数量，0 表示没有错误。
 */
async function runTscForGroup(tsconfigPath, files) {
  console.log(chalk.blue(`正在为 ${chalk.bold(tsconfigPath)} 检查 ${files.length} 个文件...`));
  if (process.env.SCOPED_TSC_FILES_DEBUG === "1") {
    console.log(chalk.gray(`[scoped-tsc-files] typescript => ${tsSource}`));
  }

  const host = ts.sys;
  // 1. 读取并解析 tsconfig.json 文件
  const configFile = ts.readConfigFile(tsconfigPath, host.readFile);

  // 2. 检查配置文件是否存在错误
  if (configFile.error) {
    console.error(ts.formatDiagnosticsWithColorAndContext([configFile.error], {
      getCurrentDirectory: host.getCurrentDirectory,
      getNewLine: () => host.newLine,
      getCanonicalFileName: (f) => f,
    }));
    return 1; // 返回一个非零值表示配置错误
  }

  // 3. 解析 tsconfig.json 内容，获取编译选项和文件列表
  const parsedCmd = ts.parseJsonConfigFileContent(configFile.config, host, path.dirname(tsconfigPath), {}, tsconfigPath);

  // 4. 检查解析结果是否存在错误
  if (parsedCmd.errors.length > 0) {
     console.error(ts.formatDiagnosticsWithColorAndContext(parsedCmd.errors, {
      getCurrentDirectory: host.getCurrentDirectory,
      getNewLine: () => host.newLine,
      getCanonicalFileName: (f) => f,
    }));
    return parsedCmd.errors.length;
  }

  // 5. 使用 tsconfig 中的所有文件创建一个 program，以获取完整的上下文
  const program = ts.createProgram(parsedCmd.fileNames, parsedCmd.options);
  const allDiagnostics = [];

  // 6. 遍历传入的文件进行类型检查，获取诊断信息
  for (const file of files) {
    const sourceFile = program.getSourceFile(path.resolve(file));
    if (sourceFile) {
      const diagnostics = ts.getPreEmitDiagnostics(program, sourceFile);
      allDiagnostics.push(...diagnostics);
    }
  }

  // 7. 如果有任何诊断错误信息，则格式化并打印输出
  if (allDiagnostics.length > 0) {
    // 解析诊断信息并上报（等待发送完成，避免被 process.exit 提前打断）
    const reportTasks = [];
    for (const diagnostic of allDiagnostics) {
      const ruleId = `TS${diagnostic.code}`; // 错误码
      const filePath = diagnostic.file?.fileName || 'unknown'; // 文件路径（通常是绝对路径）
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'); // 错误信息（描述）
      let line;
      let column;
      if (diagnostic.file && typeof diagnostic.start === 'number') {
        const pos = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        line = pos.line + 1;
        column = pos.character + 1;
      }

      const errorLocation = buildErrorLocation(filePath, line || 0, column || 0);

      reportTasks.push(
        reportTscErrors({
          ruleId,
          errorLocation,
          info: message,
        }),
      );
    }
    // 静默失败：不影响主流程（但这里要等待发送完，避免被 process.exit 提前打断）
    try {
      await Promise.allSettled(reportTasks);
    } catch (e) {}

    console.error(ts.formatDiagnosticsWithColorAndContext(allDiagnostics, {
      getCurrentDirectory: host.getCurrentDirectory,
      getNewLine: () => host.newLine,
      getCanonicalFileName: (f) => f,
    }));
    return allDiagnostics.length;
  }

  // 8. 如果没有诊断错误信息，则返回0，表示通过检查
  return 0;
}

/**
 * 主检查函数，负责将文件按其所属的 tsconfig.json 分组，并依次进行类型检查。
 * @param {string[]} files - 从命令行传入的待检查文件列表。
 * @returns {Promise<number>} - 返回总的错误数量。
 */
async function checkFiles(files) {
  // 1. 使用 Map 将文件按 tsconfig 路径分组
  const filesByTsconfig = new Map();

  // 2. 遍历文件
  for (const file of files) {
    // 2.1 检查文件是否存在
    if (!fs.existsSync(file)) {
        console.warn(chalk.yellow(`警告: 文件未找到，已跳过: ${file}`));
        continue;
    }
    // 2.2 为每个文件查找其对应的 tsconfig.json
    const tsconfigPath = findTsConfigPath(file);
    if (!tsconfigPath) {
      console.error(chalk.red(`错误: 无法为 ${file} 找到 tsconfig.json`));
      return 1; // 返回 1 表示存在配置错误
    }

    // 2.3 将文件添加到对应的分组中
    if (!filesByTsconfig.has(tsconfigPath)) {
      filesByTsconfig.set(tsconfigPath, []);
    }
    filesByTsconfig.get(tsconfigPath).push(file);
  }

  // 3. 遍历每个分组并进行类型检查
  let totalErrors = 0;
  for (const [tsconfigPath, files] of filesByTsconfig) {
    const errorCount = await runTscForGroup(tsconfigPath, files);
    totalErrors += errorCount;
    }

    // 4. 检查是否存在错误
    if (totalErrors === 0) {
      console.log(chalk.green('🎉 所有文件检查成功！'));
    } else {
      console.log(chalk.red(`🚨 检查完成，共发现 ${totalErrors} 个错误。`));
    }
    return totalErrors;
  }

// 脚本主入口：立即执行的异步函数
(async () => {
  // 1. 从命令行参数中获取参数
  const args = process.argv.slice(2);
  const isAll = args.includes('--all');

  // 2. 获取文件列表（过滤掉以 - 开头的参数）
  let files = args.filter(arg => !arg.startsWith('-'));

  // 3. 如果存在 --all 参数，则扫描所有文件
  if (isAll) {
    console.log(chalk.blue('正在扫描所有 TypeScript 文件...'));
    // 默认扫描 packages 目录，如果不存在则扫描当前目录
    const scanDir = fs.existsSync('packages') ? 'packages' : '.';
    const scannedFiles = getAllTsFiles(scanDir);
    console.log(chalk.blue(`扫描到 ${scannedFiles.length} 个文件。`));
    // 如果命令行还指定了其他文件，合并进去
    files = [...new Set([...files, ...scannedFiles])];
  }

  // 4. 检查文件列表是否为空
  if (files.length === 0) {
    console.log(chalk.yellow('没有需要检查的文件。'));
    console.log(chalk.gray('用法:'));
    console.log(chalk.gray('  ts-check-monorepo <files...>'));
    console.log(chalk.gray('  ts-check-monorepo --all'));
    process.exit(0);
  }

  // 5. 调用checkFiles进行类型检查
  try {
    const totalErrors = await checkFiles(files);
    if (totalErrors > 0) {
      console.error(chalk.red(`🚨 TypeScript 类型检查未通过，共 ${totalErrors} 个错误。`));
      process.exit(1); // 以失败状态码退出
    } else {
      console.log(chalk.green("🎉 TypeScript 类型检查通过！"));
    }
  } catch (error) {
    if (error instanceof Error) {
      console.error(chalk.red(error.message));
    } else {
      console.error(chalk.red('发生未知错误。'));
    }
    process.exit(1); // 以失败状态码退出
  }
})();