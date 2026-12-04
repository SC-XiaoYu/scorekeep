'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    record: { type: Object, value: null },
    showRevoke: { type: Boolean, value: false },
    showRespond: { type: Boolean, value: false },
    showCancel: { type: Boolean, value: false }
  },
  methods: {
    onTap() {
      this.triggerEvent('tap', { record: this.data.record });
    },
    onRevoke() {
      this.triggerEvent('revoke', { record: this.data.record });
    },
    onRespond() {
      this.triggerEvent('respond', { record: this.data.record });
    },
    onCancel() {
      this.triggerEvent('cancel', { record: this.data.record });
    }
  }
});
