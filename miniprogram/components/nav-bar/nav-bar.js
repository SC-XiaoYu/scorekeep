'use strict';

Component({
  options: { addGlobalClass: true, multipleSlots: true },
  properties: {
    title: { type: String, value: '' },
    showBack: { type: Boolean, value: true }
  },
  data: {
    statusBarHeight: 20,
    navHeight: 44
  },
  lifetimes: {
    attached() {
      let statusBarHeight = 20;
      let navHeight = 44;
      try {
        const sys = wx.getSystemInfoSync();
        statusBarHeight = sys.statusBarHeight || 20;
        const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
        if (menu && menu.top) navHeight = (menu.top - statusBarHeight) * 2 + menu.height;
      } catch (e) {
        // ignore
      }
      this.setData({ statusBarHeight, navHeight });
    }
  },
  methods: {
    onBack() {
      this.triggerEvent('back');
    }
  }
});
