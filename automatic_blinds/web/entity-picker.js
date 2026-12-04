const inputSelector = 'input[data-entity-domains]'

const normalize = value => value.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replaceAll('ł','l')

export function entityToken(value,caret,multiple) {
  if (!multiple) return {start:0,end:value.length,query:value.trim(),otherIds:[]}
  const start = caret > 0 ? value.lastIndexOf(',',caret - 1) + 1 : 0
  const next = value.indexOf(',',caret)
  const end = next < 0 ? value.length : next
  const otherIds = (value.slice(0,start) + ' ' + value.slice(end)).split(/[\s,]+/).filter(Boolean)
  return {start,end,query:value.slice(start,end).trim(),otherIds}
}

export function matchingEntities(catalog,domains,deviceClasses,token) {
  const search = normalize(token.query)
  const words = search.split(/\s+/).filter(Boolean)
  return catalog.flatMap(entity => {
    if (!domains.includes(entity.id.split('.')[0]) || token.otherIds.includes(entity.id)) return []
    const id = normalize(entity.id)
    const name = normalize(entity.name)
    if (!words.every(word => id.includes(word) || name.includes(word))) return []
    const rank = search && id === search ? 0 :
      search && (id.startsWith(search) || name.startsWith(search)) ? 1 : 2
    return [{entity,rank,preferred:deviceClasses.includes(entity.deviceClass)}]
  }).sort((a,b) => a.rank-b.rank || Number(b.preferred)-Number(a.preferred) ||
    a.entity.name.localeCompare(b.entity.name) || a.entity.id.localeCompare(b.entity.id))
    .slice(0,10).map(({entity}) => entity)
}

export function attachEntityPicker(root,{t,escape,load}) {
  let input, options = [], selected = -1
  let catalog, failed = false, pending

  const listFor = field => root.querySelector('#' + field.getAttribute('aria-controls'))

  function close() {
    if (!input) return
    input.setAttribute('aria-expanded','false')
    input.removeAttribute('aria-activedescendant')
    const list = listFor(input)
    if (list) list.hidden = true
    input = undefined
    options = []
    selected = -1
  }

  function show() {
    if (!input?.isConnected || input.disabled || root.hidden) {close();return}
    const list = listFor(input)
    if (!list) return
    const token = entityToken(input.value,input.selectionStart,input.hasAttribute('data-entity-multiple'))
    const domains = input.dataset.entityDomains.split(' ')
    const deviceClasses = (input.dataset.entityClasses ?? '').split(' ')
    const previous = options[selected]?.id
    options = matchingEntities(catalog ?? [],domains,deviceClasses,token)
    selected = options.findIndex(item => item.id === previous)
    input.setAttribute('aria-expanded','true')
    list.hidden = false
    const message = failed ? 'entitySuggestionsFailed' : !catalog ? 'entitySuggestionsLoading' : 'entitySuggestionsEmpty'
    list.innerHTML = options.length ? options.map((item,index) => {
      const current = item.state === undefined ? t('unknown') : t(item.state)
      const value = current + (item.unit ? ' ' + item.unit : '') +
        (item.position === undefined ? '' : ' · ' + item.position + '%')
      return `<div id="${list.id}-${index}" class="entity-option" role="option" aria-selected="${index === selected}" data-entity-option="${index}">
        <span><strong>${escape(item.name)}</strong><small>${escape(item.id)}</small></span>
        <span class="entity-option-value">${escape(value)}</span>
      </div>`
    }).join('') : `<div class="entity-picker-message" role="presentation">${escape(t(message))}</div>`
    if (selected < 0) input.removeAttribute('aria-activedescendant')
    else input.setAttribute('aria-activedescendant',list.id + '-' + selected)
  }

  function refresh() {
    if (!input?.isConnected || root.hidden) return
    if (pending) return pending
    pending = (async () => {
      try {
        const next = await load()
        failed = false
        if (JSON.stringify(next) === JSON.stringify(catalog)) return
        catalog = next
      } catch {
        failed = true
        catalog = undefined
      }
      if (input) show()
    })().finally(() => {pending = undefined})
    return pending
  }

  function open(field) {
    if (!field.matches(inputSelector) || field.disabled) return
    if (input !== field) close()
    input = field
    show()
    void refresh()
  }

  function select(index) {
    const id = options[index]?.id
    if (!id || !input) return
    const field = input
    if (field.hasAttribute('data-entity-multiple')) {
      const {start,end} = entityToken(field.value,field.selectionStart,true)
      const before = field.value.slice(0,start).split(/[\s,]+/).filter(Boolean)
      const after = field.value.slice(end).split(/[\s,]+/).filter(Boolean)
      const prefix = [...before,id].join(', ')
      field.value = after.length ? prefix + ', ' + after.join(', ') : prefix + ', '
      field.setSelectionRange(prefix.length + 2,prefix.length + 2)
    } else {
      field.value = id
    }
    close()
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }

  root.addEventListener('focusin',event => open(event.target))
  root.addEventListener('focusout',event => {if (event.target === input) close()})
  root.addEventListener('input',event => {
    if (event.target === input) show()
    else if (event.isTrusted && event.target.matches(inputSelector)) open(event.target)
  })
  root.addEventListener('pointerdown',event => {
    if (event.target.closest('[data-entity-option]')) event.preventDefault()
  })
  root.addEventListener('click',event => {
    const option = event.target.closest('[data-entity-option]')
    if (option) select(Number(option.dataset.entityOption))
    else if (event.target.matches(inputSelector)) {
      if (event.target === input) show()
      else open(event.target)
    }
  })
  root.addEventListener('keydown',event => {
    const field = event.target
    if (!field.matches(inputSelector)) return
    if (event.key === 'Escape' && field === input) {
      event.preventDefault()
      close()
      return
    }
    if (event.key === 'Enter' && field === input && selected >= 0) {
      event.preventDefault()
      select(selected)
      return
    }
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return
    if (field !== input) open(field)
    if (!options.length) return
    event.preventDefault()
    const previous = selected
    selected = event.key === 'ArrowDown' ? (selected + 1) % options.length :
      (selected < 0 ? options.length - 1 : (selected - 1 + options.length) % options.length)
    const list = listFor(field)
    list.children[previous]?.setAttribute('aria-selected','false')
    const option = list.children[selected]
    option.setAttribute('aria-selected','true')
    field.setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
  })
  return {refresh,close}
}
