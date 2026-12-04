export function drawSunFlare(ctx,x,y,radius,belowHorizon = false) {
  ctx.save()
  ctx.translate(x,y)
  ctx.scale(radius,radius)
  ctx.globalAlpha *= belowHorizon ? .6 : 1

  const halo = ctx.createRadialGradient(0,0,0,0,0,1)
  halo.addColorStop(0,'#fff9de')
  halo.addColorStop(.12,'#ffecac')
  halo.addColorStop(.32,'#ffc55470')
  halo.addColorStop(.66,'#ffad2128')
  halo.addColorStop(1,'#ffad2100')
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(0,0,1,0,Math.PI * 2)
  ctx.fill()

  const light = ctx.createRadialGradient(0,0,.03,0,0,1)
  light.addColorStop(0,'#fffef7')
  light.addColorStop(.26,'#ffe79cd9')
  light.addColorStop(.65,'#ffca4d57')
  light.addColorStop(1,'#ffca4d00')
  ctx.fillStyle = light
  const rays = [1,.62,.85,.66,.9,.72,1,.62,.8,.68]
  ctx.rotate(-.16)
  for (const length of rays) {
    ctx.beginPath()
    ctx.moveTo(0,-.045)
    ctx.lineTo(length,0)
    ctx.lineTo(0,.045)
    ctx.fill()
    ctx.rotate(Math.PI * 2 / rays.length)
  }
  ctx.fillStyle = '#fffefa'
  ctx.beginPath()
  ctx.arc(0,0,.075,0,Math.PI * 2)
  ctx.fill()
  ctx.restore()
}
