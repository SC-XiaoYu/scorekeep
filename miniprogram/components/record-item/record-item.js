'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    record: { type: Object, value: null },
    // S5：记录「来源去向」默认展开（默认 false = 严格等价旧行为）
    expandDefault: { type: Boolean, value: false },
    showRevoke: { type: Boolean, value: false },
    showRespond: { type: Boolean, value: false },
    showCancel: { type: Boolean, value: false }
  },
  data: { expanded: false },
  lifetimes: {
    attached() {
      if (this.data.expandDefault) this.setData({ expanded: true });
    }
  },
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
