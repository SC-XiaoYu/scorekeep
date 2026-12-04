'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    members: { type: Array, value: [] },
    meOpenid: { type: String, value: '' },
    frozen: { type: Boolean, value: false },
    canExit: { type: Boolean, value: false }
  },
  methods: {
    onAvatar(e) {
      const openid = e.currentTarget.dataset.openid;
      const left = !!e.currentTarget.dataset.left;
      // 已离场仍回调，由房间页 Toast 提示「不可记账」；自己的头像进「我的」
      this.triggerEvent('playerTap', { openid, left });
    },
    onExit() {
      this.triggerEvent('exitRoom');
    }
  }
});
