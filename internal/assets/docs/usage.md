# RumSDLC 0.9.0

系统本体直接运行原生可执行文件，不需要 Python、Go 或额外安装步骤。
涉及仓库的操作需要用户自行安装 Git。工程中的 agent/skill 继续使用 Python，
并保留原有的 Python、Git、POSIX 及其他工具依赖。Windows 原生系统程序与
项目脚本的运行环境是两个独立边界。

从 0.9.0 起系统层使用 Go 迭代。程序与新项目规则统一为 0.9.0，核心数据协议仍为
4.1.2。已有项目的共享配置保留原有规则来源；本机项目资源通过显式 project-update 更新。

## 直接使用

将对应系统与架构的 `rum`（Windows 为 `rum.exe`）放在长期保留的位置。
macOS/Linux 使用 `./rum`，Windows PowerShell 使用 `./rum.exe`。
无需配置 PATH；下面示例省略 `./`。离线使用不需要 GitHub 登录。

```text
rum --version
rum --help
rum --home /data/rumsdlc workspace-init --parent /work/projects --name demo --date 2026-11-06
rum --home /data/rumsdlc list
rum --home /data/rumsdlc context --project PROJECT_ID
rum --home /data/rumsdlc doctor --project PROJECT_ID
```

`--home` 是命令前的全局选项，支持 `--home=PATH`、`--ho PATH`；也可使用
`RUMSDLC_HOME`，默认设备目录是用户主目录下的 `.rumsdlc`。多设备或测试时应
分别指定目录。服务套接字的完整路径须小于 100 字节。相对路径和 `~` 由调用
命令的进程解释，启动了后台服务也不会改变路径含义。

`workspace-init` 默认在工程根创建管理库并预留 `code/`。使用 `--layout flat` 将管理库放到 `meta/`，使用 `--layout code-root` 将源码放在根目录。自定义布局可传 `--paths '{"meta":"ops/data","code":"src/client"}'`。多仓库用 `--repositories` 传入以仓库标识为键的 JSON 对象，每项声明 role、path、description，可选 extensions。管理仓库键和角色均为 meta。分支和 PR 关联用 `--repo-id` 选择仓库。

工作区根保留 Agent 入口。查看 `rum context` 返回的 repositories 各项 actual_path 和顶层 meta。迁移前备份并停止其他写入，运行 `rum workspace-migrate --project ID --layout meta-root --dry-run`。核对移动清单后，用 `--expect-revision TOKEN` 替换 `--dry-run`。迁移仅改变本机位置，中断可用 `rum workspace-migrate --project ID --recover`。新增本地源码 Git 后可在绑定路径时刷新隔离，或省略布局选项预览并应用排除更新。
`workspace-adopt --path DIR --date DATE` 接管现有本地目录并保留内容；
`workspace-import --repository OWNER/RumSDLC_ID --parent DIR` 导入远端管理数据。
仅管理 Store 时使用 `create --path DIR --name NAME --date DATE`、`register --path DIR`
或 `import --repository OWNER/RumSDLC_ID --path DIR`。

每条命令的参数通过 `rum COMMAND --help` 查询；`rum explain` 返回命令、数据模型、
命名规则和本手册的位置；`rum explain --action ACTION` 返回某项业务操作的参数。

## 新工作区的 AGENTS.md 模板

```text
rum agents-template --file ./team-rules.md
rum agents-template
rum agents-template --clear
```

模板是当前设备目录下的配置。设置时复制文件正文，之后可移动或删除源文件。
模板须为非空 UTF-8 文本，最大 1 MiB。初始化、接管或导入新工作区时，
RumSDLC 将模板追加到工程根目录的内置 `AGENTS.md`。模板中的
`{{project_name}}` 和 `{{project_id}}` 会替换为工作区名称和实际 Project ID。

修改或清除模板只对后续接入生效。`doctor` 会将已投放的正文列为本地定制。
运行 `project-update` 或 `agent-install` 刷新该工程前，先备份
`AGENTS.md` 并移走原文件，刷新后将自定义段落合并进新的内置指引。

## 本机浏览器界面

```text
rum ui
rum --home /data/rumsdlc ui --no-open
rum ui --port 18742
```

`ui` 在前台启动只绑定 `127.0.0.1` 的 HTTP 服务，打印地址并默认打开现有浏览器。
默认自动选择可用端口；显式端口被占用则报错。重复执行会启动独立实例并打印各自地址。
`--no-open` 只打印地址，适合手动打开浏览器。关掉标签页不会关闭服务；回到启动终端按
Ctrl-C 正常停止。没有登记项目时显示空态，不自动初始化登记、导入、同步或登录。

界面仅浏览业务数据，不开放业务保存、配置或升级操作；浏览状态留在内存。
服务与网页资源嵌入同一个程序版本，跟随原安装/更新机制一起升级。升级前先停止所有
`rum ui` 实例和其他运行中命令/daemon。HTTP 服务持有安装 lease，退出会取消并等待
在途读取；运行期允许设备目录中的安装锁文件，不写登记、项目快照或正文。
浏览器使用用户现有版本，不包含在 RumSDLC 升级包中。该界面无需启动 daemon。

## 可选的固定入口与升级

直接执行下载的程序即可使用。需要固定全局命令和可切换版本的入口时再运行：

```text
rum --home /data/rumsdlc install --destination /apps/rumsdlc/0.9.0 --bin-dir /commands
```

升级使用新下载的原始可执行文件以及新的版本目录，不能使用已经安装的转发入口
覆盖该入口自身。先停止运行中的 RumSDLC 命令与项目脚本；后台服务用
`rum daemon stop` 显式关闭。安装器发现运行中会拒绝升级，不强制停止进程。
从 0.8.0 之前的版本首次升级，需要确认旧入口均已关闭后增加 `--confirm-legacy-idle`。

安装不登录、不启用同步、不启动服务，也不读取或改写工程数据和 registry。
入口变更采用事务记录；普通失败回退，进程中断使用下载的程序执行：

```text
rum --home /data/rumsdlc install --recover-only
```

恢复保留外部编辑和无法确认归属的锁。旧版全工程安装事务必须显式恢复；
不要删除记录来绕过冲突。工程资源更新是单独操作：

```text
rum project-update --project PROJECT_ID --dry-run
rum project-update --project PROJECT_ID --expect-revision PREVIEW_TOKEN
```

需要接续中断的项目资源更新时使用 `agent-install --project PROJECT_ID`。
更新会保护自定义内容；`doctor` 检查兼容性与完整性，不自动修复。
未显式更新的旧工程保留原资源和原有环境依赖。

## 元数据同步与代码边界

GitHub 同步可使用已配置的 Git 凭据助手或 `GH_TOKEN`/`GITHUB_TOKEN`。
已有 `gh` 登录也可继续使用，但系统不要求安装 `gh`。固定账户时使用
`setup --confirm-login LOGIN`，其凭据必须可从该账户的已有登录或 Git 凭据助手取得；
`setup --global-credentials` 选择全局凭据策略。

```text
rum identity
rum setup --confirm-login alice
rum project-identity --project PROJECT_ID
rum enable --project PROJECT_ID
rum sync --project PROJECT_ID
rum disable --project PROJECT_ID
rum discover
```

管理仓库使用独立 Git 数据与账户策略，代码仓库保留本地 Git 认证和作者设置。
`bind-code` 记录路径、仓库、Topic 分支或 review 关联；系统不会自动巡查代码，
也不会代替 agent 推送或验收。`observe-code --project ID --remote --topic TOPIC_ID`
只读取显式登记的远端 review 事实，不修改业务状态。

冲突保留候选与冲突 ID；按报告完成核对后，使用
`resolve --project ID --conflict-id ID --accept`，或 `conflict-retry` 重新准备。
不同实体的独立变更可自动合并；同一实体冲突须显式处理。

## 流程数据、文档与迁移

`platform --project ID --operation OP --args JSON` 提供工作流接口，
`--args @FILE` 读取调用者目录中的文件，`--args -` 读取标准输入。
写操作先以 `dry_run: true` 获取 revision，再提交 `expect`；文档使用内容哈希保护。
Project、Milestone、Iteration、Line、Topic、Task 的原有约束与历史验证保持有效。

独立 Store 可使用内置原生工具，无需 Python：

```text
rum tool workflow -- command --store DIR --request request.json --dry-run
rum tool workflow -- command --store DIR --request request.json --expect-revision TOKEN
rum tool workflow -- query --store DIR --view overview --format markdown
rum tool workflow -- check --store DIR
rum tool workflow -- lock-status --store DIR
rum tool migrate -- --help
```

`tool migrate` 将支持的旧版快照转换到新空目录，预览令牌同时固定源内容和目标，
保留源文件归档与文档，失败不删除其他写入者的文件。锁恢复需要匹配 owner 和
显式空闲确认，未知或活动写入者的锁不会被回收。

`tool git_adapter`、`tool repo_check`、`tool commit_check` 是原有项目 Python 工具，
仍要求其 Python 环境。项目中的 `rum.py` 和 workflow 入口仅转发到本机 Go 程序。

## 可选后台服务

```text
rum daemon start
rum daemon status
rum daemon stop
```

默认同步周期 60 秒、发现周期 600 秒，可通过 `--interval` 和
`--discovery-interval` 调整；同步周期至少 5 秒，发现周期不得更短。
`daemon run` 前台运行，便于交给操作系统的服务管理器。
未启动服务时，CLI 直接使用相同应用逻辑；不需要提前配置服务。

## Topic 编号与开发分支

用户引用 Topic 时统一使用 `T1`、`T2`，不补零。编号在同一项目的追加创建历史中稳定；关闭、调整里程碑/迭代/开发线不改变编号，超过 `T999` 后继续使用 `T1000`。原有 Topic 也按创建历史获得编号。

查询 JSON 增加 `short_id`，保留机器关联用的长 `id`；创建预检/执行保留 `result` 并增加 `short_id`。例如 `rum tool workflow -- query --store meta --view show --table topics --id T1`，以及 `rum tool workflow -- document --store meta --table topics --id T1 --field context`。结构化操作参数支持短编号；Task 可写作 `T1/t001`。既有长 ID、正文路径与历史引用继续可用，不接受 `T-1` 或 `T01`。

新分支建议为 `feat/T42-export-report`；类型保留 `feat/fix/docs/refactor/chore`，spike 使用 chore。显式合法名称和已有分支关联优先，名称不决定 Topic 归属。

短编号的作用域为 Project 的共同历史。共享 Store 上预检后有其他写入，需刷新预检再执行。不同设备离线新建时可能出现相同临时编号；长 ID 仍区分身份，同步会停止自动合并并保留冲突候选，错误列出冲突编号及双方长 ID。先决定分配顺序，从共同历史通过正常预检/API 重放创建（用原 `id` 和 `id_reason`），再以长 ID 重放后续操作，恢复文档/关联并检查；仅在候选正确后显式接受。共同历史编号保持，尚未共享的编号按恢复顺序确认；冲突期间用完整长 ID 沟通，不手改 state.json。

## Topic 优先级

优先级有 P0、P1、P2、P3 四级，P0 最高。已有和新建的 Topic 默认为未设置。优先级与需求池顺序、迭代排期和生命周期独立。

使用 `topic.priority` 设置或修改优先级。以下请求保存在 `priority.json`，日期、编号和依据按实际情况填写。清除时将 `priority` 改为 `null`。

```json
{
  "action": "topic.priority",
  "params": {"id": "T1", "priority": "P1"},
  "date": "2026-11-28",
  "reason": "计划复核后调整优先级",
  "evidence": "计划复核纪要",
  "decision": "维护者确认 P1"
}
```

```sh
rum tool workflow -- command --store meta --request priority.json --dry-run
rum tool workflow -- command --store meta --request priority.json --expect-revision 返回的令牌
rum tool workflow -- query --store meta --view show --table topics --id T1
rum tool workflow -- query --store meta --view members --kind workset --id POOL --priority P1
```

列表可用 `--priority unset` 筛选未设置项。需求列表、需求池和详情显示优先级，浏览器保持只读。已关闭迭代仍按冻结结果展示。
变更记录使用既有 `extension.set` 格式，旧版可继续读取和同步这些记录。

## 管理仓库命名与发现

创建管理仓库时保留 `RumSDLC_` 前缀，后缀默认取已登记的代码仓库名，没有代码来源时取 Project 显示名。
使用 `rum repository-plan --project ID` 取得可编辑建议；例如代码仓库 `source-app` 对应 `RumSDLC_source-app`。
使用 `--name edited-name` 预览自定义结果，`rum enable --project ID --repository-name edited-name` 采用最终输入创建。
显式输入可以是后缀，也可以含完整前缀；输入必须是合法 ASCII 仓库名，总长不超过 100 字符。
自动建议会规整不支持的字符，结果为空时提示建议 `RumSDLC_project`，可继续编辑。
原 `enable --repository owner/name` 用于明确选择既有仓库，与 `--repository-name` 互斥。
同一 Project 已存在的有效仓库按身份恢复，旧长名称不自动改名；名称占用时选择其他名称，不自动覆盖。

`rum discover` 只读取可访问的 `RumSDLC_` 前缀候选，逐一核验根目录 `.rumsdlc-project.json`。
`manifest_status` 分为 `valid`、`missing`、`invalid`、`unavailable`；403、限流和网络失败不会伪装成文件不存在。
`name` 是仓库名，`display_name` 是最佳可用展示名，`project_name` 是可获得的项目名，`name_source` 说明名称来自身份文件、本地项目、旧项目配置还是仓库名。
缺少/无效身份文件的候选保留诊断，不自动注册为项目；无代码项目同样可以被发现。
身份文件写入 `name` 展示项目名，现有三字段文件可读并在下一次同步时自动补充该字段；没有该字段时也可从现有 `project-config.json` 读取。显示名不用于判断 Project 身份。

保留前缀的远端改名可以在显式 `sync` 或 `enable` 时恢复：必须同时核对数字仓库 ID、Project ID 和 genesis。
核验成功才更新本地配置、设备绑定及单一的 origin fetch/push URL；不同仓库、身份文件不匹配或 origin 被另行修改时拒绝操作。
远端旧名称已被其他仓库使用时，仍按原数字 ID 查找，不能按同名接管。整个流程不改变项目 ID、代码仓库关联或业务历史。
该能力恢复已经发生的远端改名，不主动请求 GitHub 为仓库改名。

## 管理仓库提交消息

所有管理仓库自动提交（检查点、自动合并、接受冲突结果、仓库改名配置刷新）统一为单行：

```text
2026-11-11T00:32:10+08:00 | user="iLoner121 <80140230+iLoner121@users.noreply.github.com>" | device="EdvinMac-mini"
```

时间采用 RFC3339、精确到秒并保留时区，与该 commit 的 author/committer 日期一致。
`user` 使用管理仓库实际提交者的 Git 姓名与邮箱，Git 自带的身份字段仍正常保存。
`device` 默认使用本机 hostname，名称不可用时回退本机登记的 device_id；字段按引号字符串转义，保持单行。
这些信息在消息中重复呈现是为了统一浏览，不用于推导 Project 身份或同步权限。
无变化不创建新提交，既有历史消息不重写；产品代码仓库仍遵守自己的提交规范。

## 检查更新与本机自更新

```text
rum version
rum check-update
rum update-status
rum update-config --enabled true
rum daemon start
rum update-ack --version 1.0.0
rum daemon stop
rum update
rum update-status --operation 操作编号
```

`version` 返回发行版本、渠道、提交和 dirty 信息；`--version` 保留便捷单行。
正式发行版本仍按 SemVer 推进，开发构建附带来源，不与工作流协议混淆。

小时检查默认关闭。启用配置不会启动服务；服务运行时才检查，停服后配置保留。
检查仅提示，命令行下次交互显示同版本一次提醒，JSON 输出不会夹杂提醒；
`update-status` 可以随时查询最近结果。暂不发送原生桌面通知。

`update` 固定一个公开稳定 Release，下载同发布的包及 checksums.json，验证后
启动原生安装协作者。命令返回 `queued` 和操作编号不代表安装已完成；旧命令和
启动器退出、安装门禁可用后才切换，最终结果以 `update-status` 的 installed 为准。
运行中的服务会阻挡安装，请先正常 `daemon stop`；不自动停服或强杀进程。

开发/unknown 构建默认不被稳定包覆盖。明确需要切回稳定版时使用：

```text
rum update --channel stable --allow-channel-switch
```

目标版本核心更低时还需显式 `--allow-downgrade`；旧包缺少安全交接能力时返回
外部安装指引，不冒充完成自动更新。portable 直接运行且没有托管安装信息时，
先用原始程序的 install 建立明确入口。

程序更新保留旧程序、home、命令目录、已有工程和检查配置。使用稳定安装入口的项目会启动设备的活动运行时。查看 `rum context` 的 `version` 和 `runtime` 可核对实际执行的程序；绑定旧安装路径的项目可以通过 `project-update` 刷新入口。

`doctor` 分别检查 Store、共享项目配置与本机资源。共享 `rules_version` 记录最初生成配置的规则来源；导入和同步按实际配置与状态格式校验。兼容的旧本机资源可继续使用，需要新规则时先预检 `project-update`。新命令的历史请求使用长 ID。已有短编号历史由支持短编号的客户端重放；某个分叉无法重放时，保留冲突候选并报告原因。
安装中断时保留事务和已校验的解压程序，按提示从原始程序执行 install --recover-only。
本机状态命令在事务恢复期间仍可读取；不要手改入口、删除锁或恢复记录。
公开查询不强制登录；已有 GH_TOKEN/GITHUB_TOKEN 可用于 API 限流，附件跨域不携带认证。
