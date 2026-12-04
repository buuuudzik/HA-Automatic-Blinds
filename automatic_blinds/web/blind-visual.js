export const appearances = ['roller','zebra','venetian','pleated','curtain','shutter']
export const movements = ['top','bottom','left','right','split','center']

const W = 160
const H = 104
const X = 7
const Y = 6
const INNER_W = W - 2 * X
const INNER_H = H - 2 * Y

function sections(position,movement) {
  const part = position / 100
  const w = INNER_W * part
  const h = INNER_H * part
  if (movement === 'bottom') return [[X,Y + INNER_H - h,INNER_W,h]]
  if (movement === 'left') return [[X,Y,w,INNER_H]]
  if (movement === 'right') return [[X + INNER_W - w,Y,w,INNER_H]]
  if (movement === 'split') return [[X,Y,w / 2,INNER_H],[X + INNER_W - w / 2,Y,w / 2,INNER_H]]
  if (movement === 'center') return [[X + (INNER_W - w) / 2,Y,w,INNER_H]]
  return [[X,Y,INNER_W,h]]
}

function fabric(g,appearance,position) {
  const colors = {
    roller:['#efe2c6','#b8a790'], zebra:['#e8dbc4','#aa9679'], venetian:['#e0e8e4','#92a9a2'],
    pleated:['#f0dfc8','#ae9a88'], curtain:['#b38b89','#704f57'], shutter:['#c9d0c3','#687b76'],
  }
  const [light,dark] = colors[appearance] ?? colors.roller
  const wash = g.createLinearGradient(X,Y,X + INNER_W,Y + INNER_H)
  wash.addColorStop(0,light)
  wash.addColorStop(1,dark)
  if (appearance === 'zebra' && position === 100) {
    // At full closure the opaque bands overlap the sheer bands.
    g.fillStyle = '#b7a58d'
    g.fillRect(X,Y,INNER_W,INNER_H)
  } else if (appearance !== 'zebra' && appearance !== 'venetian') {
    g.fillStyle = wash
    g.fillRect(X,Y,INNER_W,INNER_H)
  }
  if (appearance === 'curtain') {
    for (let x = X; x < W; x += 12) {
      const fold = g.createLinearGradient(x,0,x + 12,0)
      fold.addColorStop(0,'#2d1f286a')
      fold.addColorStop(.4,'#ffe7df55')
      fold.addColorStop(1,'#2d1f286a')
      g.fillStyle = fold
      g.fillRect(x,Y,12,INNER_H)
    }
  } else if (appearance !== 'roller') {
    const pitch = appearance === 'pleated' ? 5 : appearance === 'shutter' ? 9 : 8
    for (let y = Y; y < H; y += pitch) {
      g.fillStyle = appearance === 'zebra' || appearance === 'venetian' ? wash : '#1f29274b'
      g.fillRect(X,y,INNER_W,appearance === 'zebra' ? 4.5 : appearance === 'venetian' ? 6.4 : 1)
      if (appearance === 'pleated' || appearance === 'shutter') {
        g.fillStyle = '#ffffff74'
        g.fillRect(X,y + 1,INNER_W,1)
      }
    }
  }
}

function edge(section,movement,index) {
  const [x,y,w,h] = section
  if (movement === 'left' || (movement === 'split' && index === 0)) return [x + w,y,x + w,y + h]
  if (movement === 'right' || movement === 'split') return [x,y,x,y + h]
  if (movement === 'bottom') return [x,y,x + w,y]
  return [x,y + h,x + w,y + h]
}

function boundaries(g,regions,movement,color,dashed = false) {
  g.strokeStyle = color
  g.lineWidth = dashed ? 1.8 : 2
  g.setLineDash(dashed ? [3,2] : [])
  regions.forEach((section,index) => {
    g.beginPath()
    if (movement === 'center') {
      const [x,y,w,h] = section
      g.moveTo(x,y); g.lineTo(x,y + h)
      g.moveTo(x + w,y); g.lineTo(x + w,y + h)
    } else {
      const [x1,y1,x2,y2] = edge(section,movement,index)
      g.moveTo(x1,y1); g.lineTo(x2,y2)
    }
    g.stroke()
  })
  g.setLineDash([])
}

function paint(g,appearance,movement,position,target) {
  g.clearRect(0,0,W,H)
  g.fillStyle = '#485d57'
  g.beginPath()
  g.roundRect(0,0,W,H,7)
  g.fill()
  const sky = g.createLinearGradient(0,Y,0,H - Y)
  sky.addColorStop(0,'#83bdc9')
  sky.addColorStop(1,'#d7e9dc')
  g.fillStyle = sky
  g.fillRect(X,Y,INNER_W,INNER_H)
  g.fillStyle = '#658e80'
  g.beginPath()
  g.moveTo(X,H - Y)
  g.lineTo(X,Y + 72); g.lineTo(42,Y + 48); g.lineTo(76,Y + 68)
  g.lineTo(116,Y + 43); g.lineTo(W - X,Y + 67); g.lineTo(W - X,H - Y)
  g.fill()
  g.strokeStyle = '#e6eeeeaa'
  g.lineWidth = 2
  g.beginPath(); g.moveTo(W / 2,Y); g.lineTo(W / 2,H - Y); g.stroke()
  if (position === undefined) {
    g.fillStyle = '#243e44a0'; g.fillRect(X,Y,INNER_W,INNER_H)
    g.fillStyle = '#fff'; g.font = 'bold 25px system-ui'; g.textAlign = 'center'
    g.fillText('—',W / 2,H / 2 + 8)
  } else if (position > 0) {
    const regions = sections(position,movement)
    g.save()
    g.beginPath()
    for (const [x,y,w,h] of regions) g.rect(x,y,w,h)
    g.clip()
    fabric(g,appearance,position)
    g.restore()
    boundaries(g,regions,movement,'#3a463d')
  }
  if (target !== undefined && target !== position) {
    boundaries(g,sections(target,movement),'#063e43',true)
  }
}

function validPosition(value) {
  return value === null || value === '' || !Number.isFinite(Number(value)) ? undefined :
    Math.max(0,Math.min(100,Number(value)))
}

if (typeof customElements !== 'undefined' && !customElements.get('blind-visual')) {
  customElements.define('blind-visual',class extends HTMLElement {
    static observedAttributes = ['appearance','movement','position','target']
    #canvas
    connectedCallback() {
      if (!this.#canvas) {
        this.#canvas = document.createElement('canvas')
        this.#canvas.width = W
        this.#canvas.height = H
        this.#canvas.setAttribute('aria-hidden','true')
        this.append(this.#canvas)
      }
      this.#draw()
    }
    attributeChangedCallback() {
      if (this.#canvas) this.#draw()
    }
    #draw() {
      paint(this.#canvas.getContext('2d'),this.getAttribute('appearance') ?? 'roller',this.getAttribute('movement') ?? 'top',
        validPosition(this.getAttribute('position')),validPosition(this.getAttribute('target')))
    }
  })
}

export function visualAppearance(blind) {
  return blind.appearance ?? (blind.hasDayNightStripes ? 'zebra' : 'roller')
}
