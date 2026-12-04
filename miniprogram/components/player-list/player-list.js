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
      this.triggerEvent('playerTap', { openid });
    },
    onExit() {
      this.triggerEvent('exitRoom');
    }
  }
});
