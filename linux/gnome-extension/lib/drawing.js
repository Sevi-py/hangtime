// Cairo drawing for the limit bars, rings, the daily usage chart and the activity heatmap.
// Colors follow the theme: the foreground color of the drawing area (the menu's or the top bar's text color).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Fmt from './format.js';

/** The actor's text color as [r, g, b, a] (0–1). */
export function foreground(actor) {
    const c = actor.get_theme_node().get_foreground_color();
    return [c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255];
}

/** A light foreground means a dark background. */
export function isDark(fg) {
    return 0.299 * fg[0] + 0.587 * fg[1] + 0.114 * fg[2] > 0.5;
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

/** Width of `text` in the current font (estimated if this GJS has no textExtents binding). */
function textWidth(cr, text, fontSize) {
    try {
        const w = cr.textExtents(text)?.width;
        if (Number.isFinite(w))
            return w;
    } catch {}
    return text.length * fontSize * 0.6;
}

function setRGB(cr, rgb, alpha = 1) {
    cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], alpha);
}

/** Slightly lighter at the top, like SwiftUI's `color.gradient`. */
function gradient(rgb, y0, y1) {
    const g = new Cairo.LinearGradient(0, y0, 0, y1);
    const lift = c => Math.min(1, c + (1 - c) * 0.18);
    g.addColorStopRGBA(0, lift(rgb[0]), lift(rgb[1]), lift(rgb[2]), 1);
    g.addColorStopRGBA(1, rgb[0], rgb[1], rgb[2], 1);
    return g;
}

function paint(area, draw) {
    area.connect('repaint', a => {
        const cr = a.get_context();
        const [w, h] = a.get_surface_size();
        try {
            draw(cr, w, h, foreground(a));
        } catch (e) {
            logError(e, 'Hangtime: drawing failed');
        } finally {
            cr.$dispose();
        }
    });
}

/**
 * Horizontal bar of what's *left*. A tick marks where you'd be with perfectly even usage.
 * `color` is [r, g, b] or a function of `dark` (for colors that follow the theme).
 */
export function limitBar({remaining, pace, color, height = 6, dim = false}) {
    const area = new St.DrawingArea({style_class: 'hangtime-bar', x_expand: true, height: height + 6});
    paint(area, (cr, w, h, fg) => {
        const dark = isDark(fg);
        const rgb = typeof color === 'function' ? color(dark) : color;
        const y = (h - height) / 2;
        cr.pushGroup();
        setRGB(cr, fg, 0.13);
        roundedRect(cr, 0, y, w, height, height / 2);
        cr.fill();
        if (remaining > 0) {
            const fw = Math.max(height, w * remaining);
            cr.setSource(gradient(rgb, y, y + height));
            roundedRect(cr, 0, y, fw, height, height / 2);
            cr.fill();
        }
        if (pace !== null && pace !== undefined) {
            const tw = 2.5;
            const x = Math.min(Math.max(w * pace - tw / 2, 0), w - tw);
            // Outlined so it stays visible on any bar color.
            cr.setSourceRGBA(dark ? 0.1 : 1, dark ? 0.1 : 1, dark ? 0.12 : 1, 0.85);
            roundedRect(cr, x - 0.75, 0, tw + 1.5, h, 1.8);
            cr.fill();
            setRGB(cr, fg, 1);
            roundedRect(cr, x, 0.75, tw, h - 1.5, 1.25);
            cr.fill();
        }
        cr.popGroupToSource();
        cr.paintWithAlpha(dim ? 0.45 : 1);
    });
    return area;
}

/** Ring of what's left, drawn in the text color (for the top bar, like the macOS template image). */
export const MiniRing = GObject.registerClass(
class HangtimeMiniRing extends St.Widget {
    _init({remaining, size = 20, icon = null}) {
        super._init({layout_manager: new Clutter.BinLayout(), width: size, height: size,
            y_align: Clutter.ActorAlign.CENTER, style_class: 'hangtime-ring'});
        const area = new St.DrawingArea({width: size, height: size});
        paint(area, (cr, w, h, fg) => {
            const lw = 1.9;
            const r = Math.min(w, h) / 2 - lw / 2;
            cr.setLineWidth(lw);
            setRGB(cr, fg, 0.28);
            cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
            cr.stroke();
            if (remaining > 0) {
                setRGB(cr, fg, 1);
                cr.setLineCap(Cairo.LineCap.ROUND);
                cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(remaining, 1));
                cr.stroke();
            }
        });
        this.add_child(area);
        if (icon) {
            icon.x_align = Clutter.ActorAlign.CENTER;
            icon.y_align = Clutter.ActorAlign.CENTER;
            this.add_child(icon);
        }
    }
});

function monotonePath(cr, pts) {
    if (pts.length === 0)
        return;
    cr.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
        const mx = (x0 + x1) / 2;
        cr.curveTo(mx, y0, mx, y1, x1, y1);
    }
}

/**
 * Daily usage per provider as overlaid area + line series (like the macOS panel chart).
 * `series` = [{rgb: [r,g,b] | (dark) => [r,g,b], values: [number]}], all the same length.
 */
export function dailyChart({series, metric, height = 130, labels = []}) {
    const area = new St.DrawingArea({style_class: 'hangtime-chart', x_expand: true, height});
    paint(area, (cr, w, h, fg) => {
        const dark = isDark(fg);
        const n = Math.max(1, ...series.map(s => s.values.length));
        let max = 0;
        for (const s of series)
            for (const v of s.values) max = Math.max(max, v);
        const top = max > 0 ? max * 1.12 : 1;

        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(9);
        const axisW = Math.max(...[top, top / 2].map(v => textWidth(cr, Fmt.metric(v, metric), 9))) + 6;
        const bottomH = 13;
        const plotX = axisW, plotW = w - axisW, plotH = h - bottomH;

        // Grid and y labels.
        for (const frac of [0, 0.5, 1]) {
            const y = plotH - frac * (plotH - 4);
            setRGB(cr, fg, 0.08);
            cr.setLineWidth(1);
            cr.moveTo(plotX, Math.round(y) + 0.5);
            cr.lineTo(w, Math.round(y) + 0.5);
            cr.stroke();
            if (frac > 0) {
                setRGB(cr, fg, 0.55);
                cr.moveTo(0, y + 3);
                cr.showText(Fmt.metric(top * frac, metric));
            }
        }
        // x labels (first, middle, last day).
        setRGB(cr, fg, 0.55);
        for (const [i, text] of labels) {
            const tw = textWidth(cr, text, 9);
            const x = plotX + (n === 1 ? 0 : (i / (n - 1)) * plotW);
            cr.moveTo(Math.min(Math.max(x - tw / 2, plotX), w - tw), h - 2);
            cr.showText(text);
        }

        const xy = (i, v) => [plotX + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW), plotH - (v / top) * (plotH - 4)];
        for (const s of series) {
            const rgb = typeof s.rgb === 'function' ? s.rgb(dark) : s.rgb;
            const pts = s.values.map((v, i) => xy(i, v));
            if (pts.length === 0)
                continue;
            // Area
            monotonePath(cr, pts);
            cr.lineTo(pts[pts.length - 1][0], plotH);
            cr.lineTo(pts[0][0], plotH);
            cr.closePath();
            setRGB(cr, rgb, 0.15);
            cr.fill();
            // Line
            monotonePath(cr, pts);
            setRGB(cr, rgb, 1);
            cr.setLineWidth(1.6);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.stroke();
        }
    });
    return area;
}

/**
 * GitHub-style activity grid: as many weeks as fit the width, today in the last column.
 * `totals[yyyy-MM-dd] = value`; `rgb` = null for the text color.
 */
export function heatmap({totals, rgb, height = 100, spacing = 2.5, firstWeekday = 0}) {
    const area = new St.DrawingArea({style_class: 'hangtime-heatmap', x_expand: true, height});
    paint(area, (cr, w, h, fg) => {
        const color = rgb ?? fg;
        const labelW = 24, labelH = 12;
        const cell = (h - labelH - spacing * 6) / 7;
        if (cell <= 1)
            return;
        const weeks = Math.max(1, Math.floor((w - labelW + spacing) / (cell + spacing)));
        const today = Fmt.startOfDay();
        const weekday = (today.getDay() - firstWeekday + 7) % 7;
        const start = new Date(today);
        start.setDate(start.getDate() - (weeks - 1) * 7 - weekday);

        const values = Object.values(totals);
        const max = values.length ? Math.max(...values) : 0;
        const level = v => {
            if (v <= 0 || max <= 0)
                return 0;
            const r = Math.sqrt(v / max);   // 4 buckets, sqrt so light days still show
            return r > 0.75 ? 1 : r > 0.5 ? 0.75 : r > 0.25 ? 0.5 : 0.3;
        };

        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(8);
        // Weekday labels (every other row).
        setRGB(cr, fg, 0.55);
        for (let d = 0; d < 6; d += 2) {
            const date = new Date(start);
            date.setDate(start.getDate() + d);
            cr.moveTo(0, labelH + d * (cell + spacing) + cell / 2 + 3);
            cr.showText(date.toLocaleDateString(undefined, {weekday: 'short'}));
        }
        let lastMonth = -1;
        for (let wk = 0; wk < weeks; wk++) {
            const x = labelW + wk * (cell + spacing);
            const first = new Date(start);
            first.setDate(start.getDate() + wk * 7);
            if (first.getDate() <= 7 && first.getMonth() !== lastMonth && wk < weeks - 1) {
                lastMonth = first.getMonth();
                setRGB(cr, fg, 0.55);
                cr.moveTo(x, 9);
                cr.showText(first.toLocaleDateString(undefined, {month: 'short'}));
            }
            for (let d = 0; d < 7; d++) {
                const date = new Date(start);
                date.setDate(start.getDate() + wk * 7 + d);
                if (date > today)
                    continue;
                const v = totals[Fmt.dayKey(date)] ?? 0;
                const y = labelH + d * (cell + spacing);
                if (v > 0)
                    setRGB(cr, color, level(v));
                else
                    setRGB(cr, fg, 0.07);
                roundedRect(cr, x, y, cell, cell, Math.max(1.5, cell * 0.22));
                cr.fill();
            }
        }
    });
    return area;
}
