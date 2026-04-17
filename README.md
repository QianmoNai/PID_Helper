# PID Helper

PID 串口调参助手，基于 Electron + React + TypeScript，提供串口连接、反馈解析、实时双曲线展示和 PID 参数显式下发能力。

## 开发

```bash
npm install
npm run dev
```

常用命令：

- `npm run build`：构建桌面应用
- `npm run pack:win`：生成可直接双击运行的 `win-unpacked` 目录版
- `npm run dist:win`：生成 Windows 安装包和便携版 `.exe`
- `npm test`：运行解析器、状态机、缓冲区和串口服务测试

打包完成后产物位于 `release/`：

- `release/win-unpacked/PID Helper.exe`：目录版，可直接双击打开
- `release/PID Helper-Portable-0.1.0.exe`：单文件便携版，可直接双击打开
- `release/PID Helper-Setup-0.1.0.exe`：安装包

协议文档见 `docs/protocol.md`。
下位机对接要求见 `docs/lower-controller-requirements.md`。

## 联调方式

应用默认提供 `MOCK:REPLAY` 端口，用于在没有真实设备时回放内置样本并验证完整链路：

1. 启动应用后选择 `Mock Replay Device`
2. 点击“打开串口”观察 target / actual / input / error 实时曲线
3. 修改 P、I、D 草稿值并点击“修改参数”
4. Mock 设备会返回 `ACK;PID`，界面会更新为成功状态

`tests/serial-service.spec.ts` 也会用这条回放链路执行端到端验证。

## 协议假设

- 反馈帧与 ACK 帧都采用 `STX payload|checksum ETX` 结构
- `STX` 为 `0x02`，`ETX` 为 `0x03`
- 校验和为 `payload` 所有字符编码求和后按 `0xFF` 截断，再转两位十六进制大写
- 反馈 payload 形如 `12340,29.125,30.000,0.250,0.875,1.200,0.350,0.080`
- ACK payload 形如 `ACK;PID`
- PID 下发 payload 形如 `P=1.200;I=0.350;D=0.080`
- 当前发送成功语义依赖设备 ACK；超过 1500ms 未收到 ACK 判定为超时

## 本地持久化

应用会在用户目录保存：

- 最近一次成功使用的串口配置
- 最近一次成功下发并收到 ACK 的 PID 参数

## 已知限制

- 当前只支持单设备、单控制环
- 图表只保留最近 30 秒、最多 600 个样本，不提供历史回放导出
- Mock 回放用于功能联调，不代表真实设备噪声、时延和异常分布
- 若真实设备协议字段、校验规则或 ACK 语义不同，需要同步调整 `src/main/protocol-parser.ts` 与 `src/main/pid-command.ts`
