'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    room: { type: Object, value: null },
    tags: { type: Array, value: [] },
    statusTags: { type: Array, value: [] },
    pendingText: { type: Array, value: [] },
    settleModeText: { type: String, value: '' }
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
    }
  }
});
