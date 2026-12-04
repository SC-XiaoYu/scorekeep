'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    record: { type: Object, value: null },
    showRevoke: { type: Boolean, value: false },
    showRespond: { type: Boolean, value: false },
    showCancel: { type: Boolean, value: false }
  },
  data: { expanded: false },
  methods: {
    onTap() {
      const record = this.data.record;
      if (record && record.details && record.details.length) {
        this.setData({ expanded: !this.data.expanded });
      }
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
