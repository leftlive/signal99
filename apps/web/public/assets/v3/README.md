# SIGNAL-99 / Dead-Line Dan · V3

角色帧表为 160×160，横排五帧。统一 18 色调色板，建议以 320 CSS px、nearest-neighbor 或 image-rendering: pixelated 显示。早期动作的首尾多数复用 idle.png。coffee、wiggle、404、stale 和 lost 采用关键姿势停顿，部分中间帧复用。主动作的逐帧时长见 motion.json。

黑板为 blank-chalkboard.png，独立透明 PNG。角色帧里没有后墙黑板，桌边的 NEED YOU 手牌和道具仍属于角色。黑板使用独立图片或 CSS 层，建议矩形以 160 单位的场景为基准，初始坐标和大小见 motion.json。预览为摆位示意。

由已确认的 held 状态派生板上的卡片，最多显示 5 张；回到普通待机时卡片由页面状态保留。丢弃计数按批更新，废纸篓和待验收单据的叠加视觉留给页面实现，素材包没有伪造计数。

普通来电按队列逐条播放，911 可以抢占。寻呼状态和声音由真实事件更新。OP STALE 和 LINK LOST 有明确的故障动作，减少动态效果模式直接显示关键姿势。

接听沿用原有听筒动作，等待和续跑回执使用与原角色配套的新像素帧。Exchange 按来电 ID 排队和收尾。正式界面用已收到的信号回顾，不显示合成的后台处理中。故障、确认及切换场景会清理对应的播放状态。

托腮的 `waiting-strip.png` 为 800×160 RGBA，按 160×160 横排五帧。基于 ChatGPT ImageGen 的透明四格输出，将落臂、抬手和托腮手臂配准到原版角色及桌沿，第四格只在眼部引入眨眼像素，第五格回到第三格的稳定姿势。减少动态效果直接显示第三格。

展示页产品说明与 Exchange 待机共用的 `recline-strip.png` 为 800×160 RGBA，按 160×160 横排五帧。静态姿势来自 ChatGPT ImageGen 四格中的左上格，脚踝和脚尖取右下格的局部并旋转配准。桌面上的 `recline-transmitter.png` 为 20×27 RGBA，沿用 `idle.png` 中的发报机，作为独立固定图层。各端依据 motion.json 叠加发报机图层。

Exchange 在可见且链接正常时按 motion.json 的阈值调度待机。经过 20 秒待机喝咖啡，40 秒晃头，60 秒开始靠椅抖腿并每 16 秒重复，180 秒静止在 stale 条带的睡姿。睡姿属于待机表现，故障文案及指示灯依据真实连接状态。
