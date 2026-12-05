'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    room: { type: Object, value: null },
    tags: { type: Array, value: [] },
    statusTags: { type: Array, value: [] },
    pendingText: { type: Array, value: [] },
    settleModeText: { type: String, value: '' },
    // R2：退出入口从玩家行迁到头部最右，权限口径沿用 permissions.canExit
    canExit: { type: Boolean, value: false }
  },
  methods: {
    onCopy() {
      this.triggerEvent('copy');
    },
    onQrcode() {
      this.triggerEvent('qrcode');
    },
    onShare() {
      this.triggerEvent('share');
    },
    onExit() {
      this.triggerEvent('exitRoom');
    }
  }
});
