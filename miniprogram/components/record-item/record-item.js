'use strict';

Component({
  options: { addGlobalClass: true },
  properties: {
    record: { type: Object, value: null },
    // S5：记录「来源去向」默认展开（默认 false = 严格等价旧行为）
    expandDefault: { type: Boolean, value: false },
    showRevoke: { type: Boolean, value: false },
    showRespond: { type: Boolean, value: false },
    showCancel: { type: Boolean, value: false },
    // R2：列表/批次内首行不叠分隔线（组件样式隔离，父级 :first-child 选择器无法穿透）
    first: { type: Boolean, value: false }
  },
  data: { expanded: false },
  lifetimes: {
    attached() {
      if (this.data.expandDefault) this.setData({ expanded: true });
    }
  },
  methods: {
    /** 收起态右侧只有展开箭头；无可展开内容时不切换状态（避免空白展开区） */
    expandable() {
      const record = this.data.record || {};
      return (
        (!!record.detailLines && record.detailLines.length > 0) ||
        !!this.data.showRevoke ||
        !!this.data.showRespond ||
        !!this.data.showCancel
      );
    },
    onTap() {
      if (this.expandable()) this.setData({ expanded: !this.data.expanded });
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
