/* 海报：canvas 2d 绘制（固定浅色，不跟随主题；PRD 4.13.5 / 开发文档 7.9） */
'use strict';

const time = require('../../core/time');
const privacy = require('../../services/privacy');

const LIGHT = {
  bg: '#F6F8F7',
  card: '#FFFFFF',
  ink: '#152220',
  ink2: '#4E5D58',
  ink3: '#8B9A95',
  brand: '#1E8A63',
  line: '#E9EDEB',
  pos: '#12855D',
  neg: '#D2524E'
};

Component({
  options: { addGlobalClass: true },
  properties: {
    visible: { type: Boolean, value: false },
    payload: { type: Object, value: null },
    anonymous: { type: Boolean, value: false }
  },
  data: {
    canvasW: 340,
    canvasH: 560,
    saving: false
  },
  observers: {
    'visible, payload': function (visible) {
      if (visible && this.data.payload) {
        this.prepare();
      }
    }
  },
  methods: {
    noop() {},
    prepare() {
      const d = this.data.payload || {};
      const count = (d.players || []).length;
      const h = 300 + count * 60 + 90;
      this.setData({ canvasH: h }, () => {
        wx.nextTick(() => this.draw());
      });
    },
    close() {
      this.triggerEvent('close');
    },
    withCanvas(cb) {
      this.createSelectorQuery()
        .select('#poster')
        .fields({ node: true, size: true })
        .exec((res) => {
          const item = res && res[0];
          if (!item || !item.node) return;
          cb(item.node);
        });
    },
    draw() {
      const d = this.data.payload;
      if (!d) return;
      this.withCanvas((canvas) => {
        let dpr = 2;
        try {
          dpr = (wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || 2;
        } catch (e) {
          dpr = 2;
        }
        const W = this.data.canvasW;
        const H = this.data.canvasH;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this.paint(ctx, W, H, d);
        this.canvasNode = canvas;
      });
    },
    paint(ctx, W, H, d) {
      ctx.fillStyle = LIGHT.bg;
      ctx.fillRect(0, 0, W, H);

      // 头部品牌
      ctx.fillStyle = LIGHT.brand;
      this.roundRect(ctx, 20, 20, 34, 34, 10);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('牌', 37, 38);

      ctx.textAlign = 'left';
      ctx.fillStyle = LIGHT.ink;
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText('小牌本', 64, 32);
      ctx.fillStyle = LIGHT.ink3;
      ctx.font = '11px sans-serif';
      ctx.fillText('结算报表', 64, 48);

      ctx.textAlign = 'right';
      ctx.fillStyle = LIGHT.ink3;
      ctx.font = '11px sans-serif';
      ctx.fillText(time.dateTimeText(d.settledAt || Date.now()), W - 20, 32);

      // 房号卡
      ctx.fillStyle = LIGHT.card;
      this.roundRect(ctx, 20, 70, W - 40, 74, 14);
      ctx.fill();
      ctx.fillStyle = LIGHT.brand;
      ctx.font = 'bold 26px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(String(d.roomCode || ''), 34, 102);
      ctx.fillStyle = LIGHT.ink2;
      ctx.font = '11px sans-serif';
      const modeText =
        d.settleMode === 'money'
          ? `按分换算 · 每分 ${(Number(d.unitPriceCents || 0) / 100).toFixed(2)} 元`
          : '只记分 · 不换算';
      ctx.fillText(`${modeText} · ${(d.players || []).length} 人`, 34, 124);

      // 玩家
      let y = 160;
      const players = d.players || [];
      for (const p of players) {
        const label = p.label;
        ctx.fillStyle = LIGHT.card;
        this.roundRect(ctx, 20, y, W - 40, 52, 12);
        ctx.fill();

        const color = LIGHT.brand;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(44, y + 26, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(Array.from(String(label))[0] || '玩', 44, y + 26);

        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = LIGHT.ink;
        ctx.font = '13px sans-serif';
        const name = this.ellipsis(ctx, label, 120);
        ctx.fillText(name, 68, y + 24);
        if (p.isMvp) {
          ctx.fillStyle = '#B4721A';
          ctx.font = 'bold 10px sans-serif';
          ctx.fillText('MVP', 68, y + 40);
        }
        ctx.textAlign = 'right';
        ctx.fillStyle = p.netScore > 0 ? LIGHT.pos : p.netScore < 0 ? LIGHT.neg : LIGHT.ink3;
        ctx.font = 'bold 15px sans-serif';
        const main =
          d.settleMode === 'money' && p.amountCents !== null
            ? `${p.amountCents > 0 ? '+' : ''}${(p.amountCents / 100).toFixed(2)} 元`
            : `${p.netScore > 0 ? '+' : ''}${p.netScore} 分`;
        ctx.fillText(main, W - 34, y + 24);
        ctx.fillStyle = LIGHT.ink3;
        ctx.font = '10px sans-serif';
        ctx.fillText(`净分 ${p.netScore}`, W - 34, y + 40);
        y += 60;
      }

      // 合计
      y += 6;
      ctx.fillStyle = LIGHT.card;
      this.roundRect(ctx, 20, y, W - 40, 56, 12);
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.fillStyle = LIGHT.ink2;
      ctx.font = '11px sans-serif';
      if (d.settleMode === 'money') {
        ctx.fillText('应收合计 = 应付合计', 34, y + 24);
        ctx.fillStyle = LIGHT.ink;
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText(`${((d.totals && d.totals.creditCents) || 0) / 100} 元`, 34, y + 44);
      } else {
        ctx.fillText('净分合计 = 0', 34, y + 24);
        ctx.fillStyle = LIGHT.ink;
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText(`${(d.players || []).length} 位玩家`, 34, y + 44);
      }

      // 页脚三句
      y += 76;
      ctx.textAlign = 'center';
      ctx.fillStyle = LIGHT.ink3;
      ctx.font = '10px sans-serif';
      ctx.fillText('本小程序永不提供任何支付功能', W / 2, y);
      ctx.fillText('仅作为记账工具使用', W / 2, y + 16);
      ctx.fillText('与赌博无关', W / 2, y + 32);
      ctx.fillText('以上仅为记录结果，不构成债权凭证', W / 2, y + 52);
    },
    roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    },
    ellipsis(ctx, text, maxWidth) {
      let s = String(text || '');
      if (ctx.measureText(s).width <= maxWidth) return s;
      while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) s = s.slice(0, -1);
      return s + '…';
    },
    save() {
      // 保存相册属于隐私接口，先展示隐私保护指引
      privacy.ensure().then((ok) => {
        if (!ok) {
          wx.showToast({ title: '请先同意隐私保护指引', icon: 'none' });
          return;
        }
        this.saveImage();
      });
    },

    saveImage() {
      if (!this.canvasNode) {
        this.triggerEvent('failed', { message: '海报生成失败，请重试' });
        return;
      }
      this.setData({ saving: true });
      wx.canvasToTempFilePath({
        canvas: this.canvasNode,
        fileType: 'png',
        success: (res) => {
          wx.saveImageToPhotosAlbum({
            filePath: res.tempFilePath,
            success: () => {
              this.setData({ saving: false });
              this.triggerEvent('saved');
            },
            fail: (err) => {
              this.setData({ saving: false });
              if (err && /auth|deny/i.test(err.errMsg || '')) {
                wx.showModal({
                  title: '需要相册权限',
                  content: '请在设置中允许保存到相册',
                  confirmText: '去设置',
                  success: (r) => {
                    if (r.confirm) wx.openSetting({});
                  }
                });
              } else {
                this.triggerEvent('failed', { message: '海报生成失败，请重试' });
              }
            }
          });
        },
        fail: () => {
          this.setData({ saving: false });
          this.triggerEvent('failed', { message: '海报生成失败，请重试' });
        }
      });
    },
    shareImage() {
      if (!this.canvasNode) return;
      wx.canvasToTempFilePath({
        canvas: this.canvasNode,
        fileType: 'png',
        success: (res) => {
          if (wx.showShareImageMenu) {
            wx.showShareImageMenu({ path: res.tempFilePath });
          } else {
            this.save();
          }
        },
        fail: () => this.triggerEvent('failed', { message: '海报生成失败，请重试' })
      });
    }
  }
});
