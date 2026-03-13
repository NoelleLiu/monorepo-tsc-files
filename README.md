# scoped-tsc-files

一个为 Monorepo 项目设计的单文件ts检查工具。它可以弥补官方tsc工具在无法对文件做ts类型检查的缺点，同时针对monorepo结构特点，可以为每个文件找到其最近的 `tsconfig.json` 配置文件，实现动态增量文件ts类型检查效果。

这个工具在 Monorepo 项目的 pre-commit 钩子中非常有用，特别是当你只想对暂存区的文件进行类型检查，并且每个子包都可能拥有自己独立的 TypeScript 配置时。

## 为什么需要这个工具？

像 `tsc-files` 这样的工具非常出色，但它们通常假定项目的根目录下只有一个 `tsconfig.json`。在一个 Monorepo 项目中，不同的子包可能会有不同的编译器选项、路径别名或需要包含的类型定义。

本工具通过以下方式解决了这个问题：根据文件最近的 `tsconfig.json` 对它们进行分组，然后为每个分组分别独立地运行ts检查。

## 安装

你可以在你的项目中本地安装这个包：

```bash
npm install -D scoped-tsc-files
# 或者
yarn add -D scoped-tsc-files
# 或者
pnpm add -D scoped-tsc-files
```

## TypeScript 版本约束（重要）

本工具会**优先使用当前项目（执行命令时的 cwd）安装的 `typescript`** 来创建 Program 并产出诊断信息，以保证检查结果尽可能与项目实际 `tsc` 行为一致。

当项目没有安装 `typescript` 时，工具会**回退使用自身依赖的 `typescript`** 作为兜底（版本随本工具发布）。

## 使用方法

你可以直接调用命令行工具，并传入一个文件列表来进行检查。

```bash
scoped-tsc-files path/to/file1.ts packages/pkg-a/src/index.ts packages/pkg-b/src/component.tsx
```

### 结合 lint-staged 使用

这个工具与 `lint-staged` 这样的工具结合使用时，能发挥最大的威力。

在你的 `package.json` 或 `.lintstagedrc.js` 中配置：

```json
{
  "*.{ts,tsx}": [
    "scoped-tsc-files"
  ]
}
```

这样，每次你提交代码时，它都会对所有暂存区的 TypeScript 文件运行类型检查。

### 检查所有文件

如果你想对项目中的所有 TypeScript 文件进行一次完整的检查，而不是仅仅检查暂存区的文件，你可以使用 `--all` 参数。

```bash
scoped-tsc-files --all
```

当使用 `--all` 参数时，工具会：
1.  自动扫描项目中的所有 `.ts` 和 `.tsx` 文件。
2.  如果项目根目录下存在 `packages` 目录，则优先扫描该目录下的所有文件。
3.  如果不存在 `packages` 目录，则扫描当前工作目录下的所有文件。

