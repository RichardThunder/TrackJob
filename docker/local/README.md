# TrackJob 本机 Docker 版

在当前 Mac 用户下启动 Docker Desktop 并安装 ego-browser。从压缩包解压后，进入 `TrackJob/docker/local` 执行 `./start.sh`。脚本会载入随包镜像，初始化本机登录配置和设备凭证，注册 Mac 桌面连接并等待 Compose 服务就绪。Apple Silicon 版本包含 Linux ARM64 镜像。应用使用 SQLite。

- [投递工作台](http://127.0.0.1:18790/)
- [本机资料库](http://127.0.0.1:18790/?view=library)
- 工作台和资料库的默认账号和密码均为 `admin`。账号及密码保存在项目目录的 `.local/workflow-compose/登录信息.txt`。

首页为 AI 运行看板。登录一次可管理抓取、投递、问题和资料库。在「抓取与信息源」添加跟踪目标和检查间隔。JSON 来源读取 `.local/workflow-compose/vault/sources/` 下的同名文件或界面上传的文件。网站和推送页使用当前 Mac 的 ego-browser，有登录提示时在指定空间完成登录，再点击「已处理，重新检查」。

「数据导入」接受岗位和历史投递，解析后先显示预览。自由文本与非结构化网页默认连接宿主机的本地兼容模型服务 `http://127.0.0.1:1234/v1`，模型名称为 `qwen/qwen3.5-9b`。可在本目录的 `.env` 指定 `TRACKJOB_INTAKE_MODEL_URL`（从容器访问的地址）与 `TRACKJOB_INTAKE_MODEL`。模型权重由运行机器提供。标准字段的 JSON 和 CSV 可直接导入。

## 启停与演练

在 `docker/local` 目录执行以下命令。仿真申请使用虚构资料，结果可在工作台查看。

```sh
docker compose ps -a
docker compose run --rm demo
docker compose logs --tail 80 runner
docker compose down
docker compose up -d --no-build --wait
```

`web`、`vault`、`runner` 和 `fixture` 是常驻服务。`init` 在完成初始化后正常退出。网页填写通过回环端口 18793 使用当前 Mac 的 ego-browser 会话，首次登录或验证可以在原浏览器空间接手。桌面连接依赖 macOS 当前用户的图形登录会话。恢复连接可运行 `python3 mac_bridge.py install`。

## 数据与升级

服务端数据库、材料版本、回执和设备凭证保存在项目目录的 `.local/workflow-compose/`。停止服务后备份整个目录。重启或重新创建容器会复用这些文件。首次从脚本版切换时，退出原服务后，从包含 `.local/workflow-dev` 的原项目位置运行启动脚本。分发包只包含程序及仿真表单。使用新包升级时将程序放在原项目位置，保留 `.local`。

可选的本机模型配置写入本目录的 `.env`，例如 `TRACKJOB_MODEL_URL=http://host.docker.internal:1234/v1` 及服务实际提供的 `TRACKJOB_MODEL`。运行 `docker compose up -d` 使其生效。

## 可选的 Gmail 授权

已有授权且使用源代码版本的 Mac 可继续使用原有钥匙串。独立分发包首次使用邮件功能时，在项目根目录运行下列命令。令牌存入当前用户的 macOS 钥匙串，账户名称须与工作台任务一致。

```sh
python3 -m venv .local/workflow-venv
.local/workflow-venv/bin/python -m pip install httpx keyring google-auth-oauthlib
.local/workflow-venv/bin/python -c 'from local_runner.mail import connect; import sys; connect(*sys.argv[1:])' /path/to/client_secret.json '申请邮箱'
```

## 发布镜像

本包的镜像平台为 Linux ARM64。完整的 Mac 投递流程还需要 Compose 文件、宿主机连接程序及用户自行安装的 ego-browser。镜像和分发包可以单独交付，运行时私有目录 `.local/workflow-compose/` 留在各自的安装机器上。

公开分发前，应确定项目自身的许可及所用依赖的再分发条件。当前 PDF 组件 PyMuPDF 提供 AGPL 与商业许可。若按 AGPL 分发，应依适用条款向接收者提供相应源码和许可声明。此安装包包含运行所需文件，完整的前端源码和构建材料需另行提供。[PyMuPDF 许可说明](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright) · [AGPL 第 6 节](https://opensource.org/license/agpl-3.0)

要发布到自己的 Docker Hub 仓库，先将下例中的账号和版本替换为实际值。接收方若沿用本包的 Compose 配置，可将拉取的镜像重新标记为 `trackjob-workflow:local`。[Docker 官方发布流程](https://docs.docker.com/learn/content/share-your-image-on-docker-hub/)

```sh
docker login
docker tag trackjob-workflow:local YOUR_DOCKERHUB_USER/trackjob:VERSION-arm64
docker push YOUR_DOCKERHUB_USER/trackjob:VERSION-arm64
```

## 内嵌 Preview 浏览器

这是源码版的可选功能。先按上面的流程初始化本机版，在 `docker/local/.env` 中设置随机的 `TRACKJOB_PREVIEW_TOKEN`，再从项目根目录运行：

```sh
docker compose -f docker/local/compose.yaml -f docker/local/compose.preview.yaml up -d --build
```

新开的招聘申请空间会使用 Preview。已经关联 ego 空间的任务会继续在对应 ego 空间里执行。任务获得 Preview 空间后，打开任务详情，点击「查看浏览器预览」。手动操作后点击「交还控制」。任务已暂停时，再点击现有的「继续处理」，让执行器核对现场并继续。工作台会按公司和账号保存独立的 Chromium 配置。Preview 服务重启会结束活跃标签页，未保存的网页字段需要由网站草稿或人工核对恢复。

本机版使用独立的 Chromium 配置，需要在 Preview 中登录。当前侧栏显示每个工作空间的主页面，支持基本鼠标和文本输入。依赖新窗口的登录、浏览器下载和跨平台分发待验证。现有预打包发行版仍使用 ego。
