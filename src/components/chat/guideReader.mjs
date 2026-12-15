const ease = t => {
  const n = Math.max(0, Math.min(1, t))
  return n * n * (3 - 2 * n)
}

// The parent drives the script-free reader. Only the runner opens the next
// document; the pointer never clicks an arbitrary link or submits a form.
export function guideReader({evidence, marker, nextPath, observe, take, tour}) {
  const doc = evidence.ownerDocument
  const root = doc.documentElement
  const link = nextPath && Array.from(doc.querySelectorAll('[data-path]')).find(el=>el.dataset.path===nextPath)
  const player=doc.querySelector('video')
  let wasPlaying=player&&!player.paused
  const target = tour ? link || doc.querySelector('article h2, article h3') || player || evidence : evidence
  const node = !tour && doc.querySelector('[aria-current="step"]')
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  const start = performance.now()
  let top = root.scrollTop
  let from = top
  let height = root.clientHeight
  let width = root.clientWidth
  let raf, highlighted = evidence, observed = false, positioned = false
  evidence.classList.add('guiding')

  function tick(now) {
    if(!doc.defaultView)return
    if(player&&!player.paused&&!wasPlaying){take();return}
    wasPlaying=player&&!player.paused
    // WebKit blocks event listeners inside the sandbox. Compare real scroll
    // position with our last write, including native touch and keyboard scroll.
    if(width!==root.clientWidth || height!==root.clientHeight){
      width = root.clientWidth
      height = root.clientHeight
      from = top = root.scrollTop
      positioned = false
    } else if(Math.abs(root.scrollTop-top)>1){
      take()
      return
    }
    const elapsed = now-start
    const still = reduce.matches
    const progress = still ? Number(elapsed>=(tour?1600:0)) : tour?ease((elapsed-1200)/1250):ease((elapsed-170)/440)
    if(progress>.55 && highlighted!==target){
      highlighted.classList.remove('guiding')
      highlighted = target
      highlighted.classList.add('guiding')
    }
    if(!positioned || (progress>0 && !observed)){
      const rect = target.getBoundingClientRect()
      const end = Math.max(0, Math.min(root.scrollHeight-height,
        rect.top+top-(height-Math.min(height,rect.height))*.42))
      if(progress>0){
        root.scrollTop = from+(end-from)*progress
        top = root.scrollTop
      }
      const point = (node&&progress<.4?node:highlighted).getBoundingClientRect()
      marker.hidden = false
      const x = Math.max(6,Math.min(point.right-18,width-marker.offsetWidth-10))
      const y = Math.max(6,Math.min(point.bottom-2,height-marker.offsetHeight-8))
      marker.style.transform = 'translate3d('+x+'px,'+y+'px,0)'
      positioned = true
    }
    if(!marker.hasAttribute('data-positioned') && elapsed>80)marker.dataset.positioned = ''
    if(!tour && elapsed>730 && !marker.hasAttribute('data-settled'))marker.dataset.settled = ''
    if(!observed && elapsed>=(tour?2650:660)){
      observed = true
      observe()
    }
    if(tour && link && elapsed>=3950 && !marker.hasAttribute('data-selecting'))marker.dataset.selecting = ''
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return ()=>{
    cancelAnimationFrame(raf)
    highlighted.classList.remove('guiding')
    marker.hidden = true
    delete marker.dataset.positioned
    delete marker.dataset.settled
    delete marker.dataset.selecting
  }
}
