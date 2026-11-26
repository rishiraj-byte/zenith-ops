const Cesium = { Color: { fromCssColorString: (c) => ({ css: c, withAlpha: (a) => ({ css: c, alpha: a }) }) }, Cartesian3: { fromDegrees: (lon, lat, h) => ({ lon, lat, h }) }, VerticalOrigin: { BOTTOM: 1, CENTER: 0 }, HorizontalOrigin: { CENTER: 0 } };

export function createMilitaryFlightIconDataUri() {
    const canvas = document.createElement('canvas');
    canvas.width = 28;
    canvas.height = 28;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.translate(14, 14);
    ctx.fillStyle = '#ff5b5b';
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(2.6, 2.4);
    ctx.lineTo(8.2, 6.5);
    ctx.lineTo(7.2, 8.1);
    ctx.lineTo(1.3, 5.6);
    ctx.lineTo(1.3, 10.5);
    ctx.lineTo(-1.3, 10.5);
    ctx.lineTo(-1.3, 5.6);
    ctx.lineTo(-7.2, 8.1);
    ctx.lineTo(-8.2, 6.5);
    ctx.lineTo(-2.6, 2.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 91, 91, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.stroke();

    return canvas.toDataURL('image/png');
}

export function getRotationFromHeading(heading) {
    return Cesium.Math.toRadians(Number.isFinite(heading) ? heading : 0);
}
