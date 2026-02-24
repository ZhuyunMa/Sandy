// /src/runtime/widget.tsx
import { React } from 'jimu-core'
import type { AllWidgetProps } from 'jimu-core'
import { JimuMapViewComponent, JimuMapView } from 'jimu-arcgis'
import Graphic from 'esri/Graphic'

import '../style.css'
import flowsJson from '../../data/flows_top10_by_sctg.json'

// 8 categories
type FlowCategory =
  | 'SCTG01'
  | 'SCTG02'
  | 'SCTG03'
  | 'SCTG04'
  | 'SCTG05'
  | 'SCTG06'
  | 'SCTG07'
  | 'SCTG08'

interface Config {
  category?: FlowCategory
}

type PartnerFlow = { partner: string; value: number }

type CountyFlows = {
  exports: PartnerFlow[]
  imports: PartnerFlow[]
}

type FlowDir = 'export' | 'import'

interface FlowWithDir extends PartnerFlow {
  dir: FlowDir
  both?: boolean
}

const FLOW_DATA = flowsJson as Record<FlowCategory, Record<string, CountyFlows>>

// Global state key for flow display mode (observed vs simulated) — other widgets can read/write
const FLOW_DISPLAY_STORAGE_KEY = 'animated_flows_display_mode'
type FlowDisplayMode = 'observed' | 'simulated'

function getStoredFlowDisplayMode(): FlowDisplayMode {
  try {
    const v = sessionStorage.getItem(FLOW_DISPLAY_STORAGE_KEY)
    if (v === 'observed' || v === 'simulated') return v
  } catch {}
  return 'observed'
}

function setStoredFlowDisplayMode(mode: FlowDisplayMode): void {
  try {
    sessionStorage.setItem(FLOW_DISPLAY_STORAGE_KEY, mode)
  } catch {}
}

type FlowRenderState = {
  origin: __esri.Point
  flows: FlowWithDir[]
  targetMap: Record<string, __esri.Point>
  maxVal: number
}

const Widget = (props: AllWidgetProps<Config>) => {
  // ---------- category from config ----------
  const rawConfig: any = props.config
  const categoryFromConfig =
    rawConfig && typeof rawConfig.get === 'function'
      ? rawConfig.get('category')
      : rawConfig?.category

  const [autoCategory, setAutoCategory] = React.useState<FlowCategory>(
    (categoryFromConfig as FlowCategory) || 'SCTG01'
  )
  const currentCategory: FlowCategory = autoCategory

  // ---------- map view ----------
  const [jmv, setJmv] = React.useState<JimuMapView | null>(null)

  const lastSelectionRef = React.useRef<{ originFips: string; name: string } | null>(null)
  const selectedOriginFipsRef = React.useRef<string | null>(null)

  const overlayRef = React.useRef<HTMLDivElement | null>(null)
  const highlightGraphicsRef = React.useRef<__esri.Graphic[]>([])
  const autoInitChampaignRef = React.useRef(false)
  const currentRenderRef = React.useRef<FlowRenderState | null>(null)

  // ---------- SPEI ----------
  const [simCountyName, setSimCountyName] = React.useState<string>('None')
  const [originalSPEI, setOriginalSPEI] = React.useState<number | null>(null)
  const [newSPEI, setNewSPEI] = React.useState<number>(0)
  const [impactPct, setImpactPct] = React.useState<number>(0)

  const SPEI_MIN = -2.5
  const SPEI_MAX = 2.5

  // ---------- flow display mode (global state: observed vs simulated) ----------
  const [flowDisplayMode, setFlowDisplayMode] = React.useState<FlowDisplayMode>(() => getStoredFlowDisplayMode())
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === FLOW_DISPLAY_STORAGE_KEY && (e.newValue === 'observed' || e.newValue === 'simulated')) {
        setFlowDisplayMode(e.newValue)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const setFlowDisplayModeAndStore = React.useCallback((mode: FlowDisplayMode) => {
    setStoredFlowDisplayMode(mode)
    setFlowDisplayMode(mode)
  }, [])

  // ---------- slider drag + block map navigation ----------
  const slidingRef = React.useRef<boolean>(false)
  const navBlockHandlesRef = React.useRef<__esri.Handle[]>([])
  const navStateRef = React.useRef<{
    dragPanEnabled?: boolean
    mouseWheelZoomEnabled?: boolean
    doubleClickZoomEnabled?: boolean
    keyboardEnabled?: boolean
  } | null>(null)

  const disableViewNav = React.useCallback(() => {
    const view = jmv?.view as __esri.MapView
    if (!view) return
    if (navStateRef.current) return

    navStateRef.current = {
      dragPanEnabled: (view as any).navigation?.dragPanEnabled,
      mouseWheelZoomEnabled: (view as any).navigation?.mouseWheelZoomEnabled,
      doubleClickZoomEnabled: (view as any).navigation?.doubleClickZoomEnabled,
      keyboardEnabled: (view as any).navigation?.keyboardEnabled
    }

    if ((view as any).navigation) {
      ;(view as any).navigation.dragPanEnabled = false
      ;(view as any).navigation.mouseWheelZoomEnabled = false
      ;(view as any).navigation.doubleClickZoomEnabled = false
      ;(view as any).navigation.keyboardEnabled = false
    }
  }, [jmv])

  const restoreViewNav = React.useCallback(() => {
    const view = jmv?.view as __esri.MapView
    if (!view) return
    const prev = navStateRef.current
    if (!prev) return

    if ((view as any).navigation) {
      ;(view as any).navigation.dragPanEnabled = prev.dragPanEnabled ?? true
      ;(view as any).navigation.mouseWheelZoomEnabled = prev.mouseWheelZoomEnabled ?? true
      ;(view as any).navigation.doubleClickZoomEnabled = prev.doubleClickZoomEnabled ?? true
      ;(view as any).navigation.keyboardEnabled = prev.keyboardEnabled ?? true
    }

    navStateRef.current = null
  }, [jmv])

  // ---------- helpers ----------
  const toNum = (v: any): number => {
    if (typeof v === 'number') return v
    if (typeof v === 'string') return parseFloat(v)
    if (Array.isArray(v)) return toNum(v[0])
    if (v && typeof v === 'object' && 'value' in v) return toNum((v as any).value)
    return NaN
  }

  // jimu-ui Slider onChange could be (value) or (evt, value)
  const pickSliderValue = (...args: any[]): any => {
    if (args.length === 1) return args[0]
    if (args.length >= 2) {
      const a1 = args[1]
      const n1 = toNum(a1)
      if (!Number.isNaN(n1)) return a1
      return args[0]
    }
    return undefined
  }

  // ---------- state abbreviation ----------
  const STATE_FIPS_TO_ABBR: Record<string, string> = {
    '01': 'AL','02': 'AK','04': 'AZ','05': 'AR','06': 'CA','08': 'CO','09': 'CT','10': 'DE','11': 'DC','12': 'FL',
    '13': 'GA','15': 'HI','16': 'ID','17': 'IL','18': 'IN','19': 'IA','20': 'KS','21': 'KY','22': 'LA','23': 'ME',
    '24': 'MD','25': 'MA','26': 'MI','27': 'MN','28': 'MS','29': 'MO','30': 'MT','31': 'NE','32': 'NV','33': 'NH',
    '34': 'NJ','35': 'NM','36': 'NY','37': 'NC','38': 'ND','39': 'OH','40': 'OK','41': 'OR','42': 'PA','44': 'RI',
    '45': 'SC','46': 'SD','47': 'TN','48': 'TX','49': 'UT','50': 'VT','51': 'VA','53': 'WA','54': 'WV','55': 'WI','56': 'WY'
  }

  const getStateAbbrFromAttrs = (attrs: any): string => {
    const raw =
      (attrs.STATEFP != null ? String(attrs.STATEFP) : null) ??
      (attrs.statefp != null ? String(attrs.statefp) : null) ??
      (attrs['State Code'] != null ? String(attrs['State Code']) : null) ??
      (attrs.state_code != null ? String(attrs.state_code) : null)

    if (!raw) return ''
    const fips2 = raw.padStart(2, '0')
    return STATE_FIPS_TO_ABBR[fips2] || ''
  }

  // ---------- SPEI descriptor ----------
  const speiDescriptor = (v: number): string => {
    if (v > 2.0) return 'Extremely wet'
    if (v >= 1.5 && v <= 2.0) return 'Very wet'
    if (v >= 1.0 && v <= 1.49) return 'Moderately wet'
    if (v >= 0.675 && v <= 0.99) return 'Abnormally wet (or mildly wet)'
    if (v > 0 && v <= 0.675) return 'wet, near normal'
    if (v === 0) return ''
    if (v < 0 && v >= -0.675) return 'dry, near normal'
    if (v <= -0.675 && v >= -0.99) return 'Abnormally dry'
    if (v <= -1.0 && v >= -1.49) return 'Moderate drought'
    if (v <= -1.5 && v >= -2.0) return 'Severe drought'
    return 'Extreme drought'
  }

  const getCategoryByNewSPEI = (v: number) => {
    if (v < -0.675) return 'high_drought'
    if (v < 0) return 'some_drought'
    if (v < 0.675) return 'heavy_rain'
    return 'very_heavy_rain'
  }

  const originElasticity: Record<string, number> = {
    some_drought: 0.8465,
    high_drought: 0.369,
    heavy_rain: 0.636,
    very_heavy_rain: 0.581
  }

  /** 出口影响：返回值为分数，正=出口增加(↑)，负=出口减少(↓)。符号规则：|new SPEI|>|old| 时为负(更极端→出口减) */
  const computeSignedImpactFraction = React.useCallback((oldV: number, newV: number) => {
    const cat = getCategoryByNewSPEI(newV)
    const coef = originElasticity[cat] ?? 0
    const deltaAbs = Math.abs(newV - oldV)
    const magnitude = deltaAbs * coef
    const sign = Math.abs(newV) <= Math.abs(oldV) ? +1 : -1
    return sign * magnitude
  }, [])

  const impactFracSigned =
    originalSPEI == null ? 0 : computeSignedImpactFraction(originalSPEI, newSPEI)
  const effectiveImpact = flowDisplayMode === 'simulated' ? impactFracSigned : 0
  const effectiveImpactRef = React.useRef(effectiveImpact)
  effectiveImpactRef.current = effectiveImpact

  React.useEffect(() => {
    if (originalSPEI == null) {
      setImpactPct(0)
      return
    }
    setImpactPct(impactFracSigned * 100)
  }, [originalSPEI, newSPEI, impactFracSigned])

  // ---------- auto switch category by URL views= ----------
  React.useEffect(() => {
    const mapIndexToSCTG: FlowCategory[] = [
      'SCTG01','SCTG02','SCTG03','SCTG04','SCTG05','SCTG06','SCTG07','SCTG08'
    ]

    const parseViewsFromHash = (): string | null => {
      try {
        const hash = window.location.hash || ''
        const qIndex = hash.indexOf('?')
        if (qIndex < 0) return null
        const queryString = hash.slice(qIndex + 1)
        const params = new URLSearchParams(queryString)
        return params.get('views')
      } catch {
        return null
      }
    }

    const parseViewsFromSearch = (): string | null => {
      try {
        const params = new URLSearchParams(window.location.search)
        return params.get('views')
      } catch {
        return null
      }
    }

    const parseViewIndex = (): number => {
      const viewsStr = parseViewsFromHash() || parseViewsFromSearch()
      if (!viewsStr) return 0
      const first = viewsStr.split(',')[0]
      const n = parseInt(first, 10)
      if (Number.isNaN(n)) return 0
      return Math.min(7, Math.max(0, n - 1))
    }

    let prevIndex = parseViewIndex()
    setAutoCategory(mapIndexToSCTG[prevIndex])

    const timer = window.setInterval(() => {
      const idx = parseViewIndex()
      if (idx !== prevIndex) {
        prevIndex = idx
        setAutoCategory(mapIndexToSCTG[idx] || 'SCTG01')
      }
    }, 800)

    return () => window.clearInterval(timer)
  }, [])

  // ---------- redraw helper（从 ref 读 impact，供 1.5s 定时器用，避免滑块拖动时卡顿） ----------
  const redrawNow = React.useCallback(() => {
    const view = jmv?.view as __esri.MapView
    if (!view) return
    const state = currentRenderRef.current
    if (!state) return

    const { origin, flows, targetMap, maxVal } = state
    const originScreen = view.toScreen(origin)
    const impact = effectiveImpactRef.current

    drawLinesToOverlay(
      overlayRef.current,
      view,
      originScreen.x,
      originScreen.y,
      flows,
      targetMap,
      maxVal,
      impact
    )
  }, [jmv])

  // simulated 模式下每 1.5s 刷新河流粗细，避免拖动滑块时频繁重绘卡死；切回 observed 时立即刷新一次
  React.useEffect(() => {
    if (originalSPEI == null) return
    if (flowDisplayMode === 'observed') {
      redrawNow()
      return
    }
    const t = window.setInterval(redrawNow, 1500)
    return () => window.clearInterval(t)
  }, [flowDisplayMode, originalSPEI, redrawNow])

  // ---------- core: run flows for an origin county ----------
  const runFlowsForOrigin = React.useCallback(
    async (view: __esri.MapView, layer: __esri.FeatureLayer, full: __esri.Graphic, category: FlowCategory) => {
      const attrs: any = full.attributes
      const geom = full.geometry as __esri.Geometry

      let originFips = ''
      if (attrs.GEOID != null) {
        originFips = String(typeof attrs.GEOID === 'number' ? attrs.GEOID.toFixed(0) : attrs.GEOID).padStart(5, '0')
      } else if (attrs.STATEFP != null && attrs.COUNTYFP != null) {
        originFips = String(attrs.STATEFP).padStart(2, '0') + String(attrs.COUNTYFP).padStart(3, '0')
      } else if (attrs.fips != null) {
        originFips = String(attrs.fips).padStart(5, '0')
      }

      if (!originFips) {
        clearOverlay(overlayRef.current)
        view.graphics.removeMany(highlightGraphicsRef.current)
        highlightGraphicsRef.current = []
        currentRenderRef.current = null

        selectedOriginFipsRef.current = null
        setSimCountyName('None')
        setOriginalSPEI(null)
        setNewSPEI(0)
        return
      }

      const prevFips = selectedOriginFipsRef.current
      const isNewSelection = prevFips !== originFips
      selectedOriginFipsRef.current = originFips

      lastSelectionRef.current = { originFips, name: attrs.NAME || 'Unknown' }

      const stAbbr = getStateAbbrFromAttrs(attrs)
      const countyLabel = `${attrs.NAME || 'Unknown'}${stAbbr ? `, ${stAbbr}` : ''}`
      setSimCountyName(countyLabel)

      // baseline SPEI from attributes
      const numAttr = (v: any): number | null => {
        if (v == null) return null
        if (typeof v === 'number') return Number.isFinite(v) ? v : null
        const n = parseFloat(String(v))
        return Number.isFinite(n) ? n : null
      }

      const speiCandidate =
        numAttr(attrs.SPEI_avg_m) ??
        numAttr(attrs.SPEI_min_m) ??
        numAttr(attrs.SPEI_lm_mo)

      if (speiCandidate != null) {
        setOriginalSPEI(speiCandidate)
        if (isNewSelection) setNewSPEI(speiCandidate)
      } else {
        setOriginalSPEI(null)
        if (isNewSelection) setNewSPEI(0)
      }

      const flowsObj = FLOW_DATA[category]?.[originFips]
      if (!flowsObj) {
        clearOverlay(overlayRef.current)
        view.graphics.removeMany(highlightGraphicsRef.current)
        highlightGraphicsRef.current = []
        currentRenderRef.current = null
        return
      }

      const exportPartners = new Set((flowsObj.exports || []).map((f) => f.partner))
      const importPartners = new Set((flowsObj.imports || []).map((f) => f.partner))
      const bothPartners = new Set<string>()
      exportPartners.forEach((p) => { if (importPartners.has(p)) bothPartners.add(p) })

      const allFlows: FlowWithDir[] = [
        ...(flowsObj.exports || []).map((f) => ({ ...f, dir: 'export' as const, both: bothPartners.has(f.partner) })),
        ...(flowsObj.imports || []).map((f) => ({ ...f, dir: 'import' as const, both: bothPartners.has(f.partner) }))
      ].filter((f) => f.value > 0)

      if (!allFlows.length) {
        clearOverlay(overlayRef.current)
        view.graphics.removeMany(highlightGraphicsRef.current)
        highlightGraphicsRef.current = []
        currentRenderRef.current = null
        return
      }

      // origin center
      let originCenter: __esri.Point
      if ((geom as any).extent) originCenter = (geom as __esri.Polygon).extent.center
      else originCenter = geom as __esri.Point

      const partnerFips = Array.from(new Set(allFlows.map((f) => f.partner)))

      // build query where
      const fields = layer.fields || []
      const geoidFieldInfo = fields.find((fld) => fld.name === 'GEOID')
      const hasState = fields.some((fld) => fld.name === 'STATEFP')
      const hasCounty = fields.some((fld) => fld.name === 'COUNTYFP')

      let where = ''
      if (geoidFieldInfo) {
        const t = geoidFieldInfo.type
        const isString =
          typeof t === 'string' &&
          (t.toLowerCase().includes('string') || t.toLowerCase().includes('guid'))
        where = isString
          ? `GEOID IN (${partnerFips.map((f) => `'${f}'`).join(',')})`
          : `GEOID IN (${partnerFips.join(',')})`
      } else if (hasState && hasCounty) {
        where = partnerFips
          .map((f) => `(STATEFP = '${f.slice(0, 2)}' AND COUNTYFP = '${f.slice(2)}')`)
          .join(' OR ')
      } else {
        clearOverlay(overlayRef.current)
        view.graphics.removeMany(highlightGraphicsRef.current)
        highlightGraphicsRef.current = []
        currentRenderRef.current = null
        return
      }

      const targetFs = await layer.queryFeatures({
        where,
        outFields: ['GEOID', 'STATEFP', 'COUNTYFP', 'NAME'],
        returnGeometry: true
      })

      // clear old highlights/labels
      view.graphics.removeMany(highlightGraphicsRef.current)
      highlightGraphicsRef.current = []

      // origin highlight
      if (geom) {
        const originHighlight = new Graphic({
          geometry: geom,
          symbol: {
            type: 'simple-fill',
            color: [0, 128, 0, 0.35],
            outline: { type: 'simple-line', color: '#008000', width: 2.5 }
          }
        } as any)
        view.graphics.add(originHighlight as any)
        highlightGraphicsRef.current.push(originHighlight as any)

        const originName: string = attrs.NAME || 'Unknown'
        const originLabel = new Graphic({
          geometry: originCenter,
          symbol: {
            type: 'text',
            text: originName,
            color: '#333333',
            haloColor: 'white',
            haloSize: 1.5,
            font: { size: 10, family: 'sans-serif', weight: 'bold' }
          }
        } as any)
        view.graphics.add(originLabel as any)
        highlightGraphicsRef.current.push(originLabel as any)
      }

      // partner highlights + label
      const targetMap: Record<string, __esri.Point> = {}
      targetFs.features.forEach((f) => {
        const a: any = f.attributes
        const g = f.geometry as __esri.Geometry

        let center: __esri.Point
        if ((g as any).extent) center = (g as __esri.Polygon).extent.center
        else center = g as __esri.Point

        let geoid = ''
        if (a.GEOID != null) {
          geoid = String(typeof a.GEOID === 'number' ? a.GEOID.toFixed(0) : a.GEOID).padStart(5, '0')
        } else if (a.STATEFP != null && a.COUNTYFP != null) {
          geoid = String(a.STATEFP).padStart(2, '0') + String(a.COUNTYFP).padStart(3, '0')
        }
        if (!geoid) return

        targetMap[geoid] = center

        const isExportPartner = exportPartners.has(geoid)
        const isImportPartner = importPartners.has(geoid)

        let fillColor: number[] = [153, 153, 153, 0.35]
        let outlineColor: string | number[] = '#999999'
        let outlineWidth = 1.5

        if (isExportPartner && isImportPartner) {
          fillColor = [159, 125, 131, 0.35]
          outlineColor = '#9F7D83'
          outlineWidth = 2
        } else if (isExportPartner) {
          fillColor = [223, 107, 53, 0.35]
          outlineColor = '#DF6B35'
        } else if (isImportPartner) {
          fillColor = [94, 143, 208, 0.35]
          outlineColor = '#5E8FD0'
        }

        const partnerHighlight = new Graphic({
          geometry: g,
          symbol: {
            type: 'simple-fill',
            color: fillColor,
            outline: { type: 'simple-line', color: outlineColor, width: outlineWidth }
          }
        } as any)
        view.graphics.add(partnerHighlight as any)
        highlightGraphicsRef.current.push(partnerHighlight as any)

        const countyName: string = a.NAME || ''
        if (countyName) {
          const labelGraphic = new Graphic({
            geometry: center,
            symbol: {
              type: 'text',
              text: countyName,
              color: '#333333',
              haloColor: 'white',
              haloSize: 1.5,
              font: { size: 9, family: 'sans-serif', weight: 'bold' }
            }
          } as any)
          view.graphics.add(labelGraphic as any)
          highlightGraphicsRef.current.push(labelGraphic as any)
        }
      })

      const maxVal = Math.max(...allFlows.map((f) => f.value))

      currentRenderRef.current = { origin: originCenter, flows: allFlows, targetMap, maxVal }

      const originScreen = view.toScreen(originCenter)
      drawLinesToOverlay(
        overlayRef.current,
        view,
        originScreen.x,
        originScreen.y,
        allFlows,
        targetMap,
        maxVal,
        effectiveImpactRef.current
      )
    },
    [getStateAbbrFromAttrs]
  )

  // ---------- map view init ----------
  const onActiveViewChange = React.useCallback((jmView: JimuMapView) => {
    if (!jmView?.view) return
    setJmv(jmView)

    const view = jmView.view as __esri.MapView
    view.when(async () => {
      view.popup.autoOpenEnabled = false
      view.popup.collapsed = true

      // block map nav during slider drag
      navBlockHandlesRef.current.forEach((h) => h.remove())
      navBlockHandlesRef.current = []

      const dragBlocker = view.on('drag', (evt) => {
        if (slidingRef.current) evt.stopPropagation()
      })
      const wheelBlocker = view.on('mouse-wheel', (evt) => {
        if (slidingRef.current) evt.stopPropagation()
      })
      navBlockHandlesRef.current.push(dragBlocker, wheelBlocker)

      // one-time view init
      const winAny = window as any
      if (winAny._didInitChampaignFlows) return
      winAny._didInitChampaignFlows = true

      try {
        await view.goTo({ center: [-96, 38], zoom: 4 })
      } catch (err) {
        console.error('goTo failed', err)
      }
    })
  }, [])

  React.useEffect(() => {
    return () => {
      navBlockHandlesRef.current.forEach((h) => h.remove())
      navBlockHandlesRef.current = []
      restoreViewNav()
    }
  }, [restoreViewNav])

  // ---------- overlay attach ----------
  React.useEffect(() => {
    const view = jmv?.view
    if (!view) return

    const overlay = document.createElement('div')
    overlay.className = 'af-overlay'
    overlay.style.position = 'absolute'
    overlay.style.inset = '0'
    overlay.style.pointerEvents = 'none'
    overlay.style.zIndex = '2'

    ;(view.container as HTMLElement).appendChild(overlay)
    overlayRef.current = overlay

    return () => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
      overlayRef.current = null
    }
  }, [jmv])

  // ---------- click select county ----------
  React.useEffect(() => {
    if (!jmv?.view) return
    const view = jmv.view as __esri.MapView

    const handleClick = async (evt: __esri.ViewClickEvent) => {
      try {
        view.popup.collapsed = true

        const hit = await view.hitTest(evt)
        const result = hit.results.find((r) => {
          const g: any = r.graphic
          const layer: any = g?.layer
          return layer && layer.type === 'feature'
        })

        if (!result?.graphic?.attributes) {
          clearOverlay(overlayRef.current)
          view.graphics.removeMany(highlightGraphicsRef.current)
          highlightGraphicsRef.current = []
          currentRenderRef.current = null

          selectedOriginFipsRef.current = null
          setSimCountyName('None')
          setOriginalSPEI(null)
          setNewSPEI(0)
          return
        }

        const hitAttrs: any = result.graphic.attributes
        const layer = result.graphic.layer as __esri.FeatureLayer

        const oidField =
          layer.objectIdField ||
          Object.keys(hitAttrs).find((k) => k.toLowerCase().includes('objectid')) ||
          'OBJECTID'

        const oidValue = hitAttrs[oidField]
        if (oidValue == null) return

        const fs = await layer.queryFeatures({
          objectIds: [oidValue],
          outFields: ['*'],
          returnGeometry: true
        })
        if (!fs.features.length) return

        const full = fs.features[0] as __esri.Graphic
        await runFlowsForOrigin(view, layer, full, currentCategory)

        view.popup.open({ features: [full], location: evt.mapPoint })
        requestAnimationFrame(() => { view.popup.collapsed = true })
      } catch (e) {
        console.error(e)
      }
    }

    const handle = view.on('click', handleClick)
    return () => handle.remove()
  }, [jmv, runFlowsForOrigin, currentCategory])

  // ---------- on category change: rerun last selection ----------
  React.useEffect(() => {
    if (!jmv?.view || !lastSelectionRef.current) return
    const view = jmv.view as __esri.MapView
    const map: any = view.map

    const allLayers: __esri.Layer[] = (map as any).allLayers
      ? (map as any).allLayers.toArray()
      : map.layers.toArray()

    const fl = allLayers.find((lyr: any) => {
      if (lyr.type !== 'feature') return false
      const flds = (lyr as __esri.FeatureLayer).fields || []
      return flds.some((f: any) => f.name === 'GEOID')
    }) as __esri.FeatureLayer

    if (!fl) return
    const last = lastSelectionRef.current

    fl.queryFeatures({
      where: `GEOID = '${last.originFips}'`,
      outFields: ['*'],
      returnGeometry: true
    }).then((fs) => {
      if (!fs.features.length) return
      runFlowsForOrigin(view, fl, fs.features[0] as __esri.Graphic, currentCategory)
    })
  }, [currentCategory, jmv, runFlowsForOrigin])

  // ---------- auto init Champaign ----------
  React.useEffect(() => {
    if (!jmv?.view || autoInitChampaignRef.current) return
    const view = jmv.view as __esri.MapView
    const map: any = view.map

    const allLayers: __esri.Layer[] = (map as any).allLayers
      ? (map as any).allLayers.toArray()
      : map.layers.toArray()

    const fl = allLayers.find((lyr: any) => {
      if (lyr.type !== 'feature') return false
      const flds = (lyr as __esri.FeatureLayer).fields || []
      return flds.some((f: any) => f.name === 'GEOID')
    }) as __esri.FeatureLayer

    if (!fl) return

    fl.queryFeatures({
      where: `GEOID = '17019'`,
      outFields: ['*'],
      returnGeometry: true
    })
      .then((fs) => {
        if (!fs.features.length) return
        autoInitChampaignRef.current = true
        runFlowsForOrigin(view, fl, fs.features[0] as __esri.Graphic, currentCategory)
      })
      .catch((e) => console.error(e))
  }, [jmv, currentCategory, runFlowsForOrigin])

  // ---------- redraw on extent/scale/rotation ----------
  React.useEffect(() => {
    if (!jmv?.view) return
    const view = jmv.view as __esri.MapView

    const redraw = () => {
      const state = currentRenderRef.current
      if (!state) return

      const { origin, flows, targetMap, maxVal } = state
      const originScreen = view.toScreen(origin)

      drawLinesToOverlay(
        overlayRef.current,
        view,
        originScreen.x,
        originScreen.y,
        flows,
        targetMap,
        maxVal,
        effectiveImpact
      )
    }

    const h1 = view.watch('extent', redraw)
    const h2 = view.watch('scale', redraw)
    const h3 = view.watch('rotation', redraw)

    return () => {
      h1.remove()
      h2.remove()
      h3.remove()
    }
  }, [jmv, effectiveImpact])

  // ---------- UI values ----------
  const newSPEIDisplayVal = Number.isFinite(newSPEI) ? newSPEI : 0
  const newSPEICat = speiDescriptor(newSPEIDisplayVal)

  return (
    <div className="af-root" style={{ position: 'relative', width: '100%', height: '100%' }}>
      <JimuMapViewComponent
        useMapWidgetId={props.useMapWidgetIds?.[0]}
        onActiveViewChange={onActiveViewChange}
      />

      {/* SPEI panel - 用冒泡阶段拦截事件，让内部按钮先响应 */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          width: 320,
          padding: 12,
          background: 'rgba(255,255,255,0.95)',
          border: '1px solid #ddd',
          borderRadius: 10,
          boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
          zIndex: 9999,
          pointerEvents: 'auto'
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div style={{ fontWeight: 800, marginBottom: 8 }}>SPEI Simulation (Origin)</div>

        <div style={{ marginBottom: 6 }}>
          <b>County:</b> {simCountyName}
        </div>

        <div style={{ marginBottom: 6 }}>
          <b>Current SPEI:</b>{' '}
          {originalSPEI == null ? 'N/A' : `${originalSPEI.toFixed(2)} (${speiDescriptor(originalSPEI)})`}
        </div>

        <div style={{ marginBottom: 6 }}>
          <b>New SPEI:</b> {newSPEIDisplayVal.toFixed(2)}, {newSPEICat}
        </div>

        {/* numeric input */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
          <b style={{ width: 70 }}>Set SPEI (-2.5, 2.5):</b>
          <input
            type="number"
            min={SPEI_MIN}
            max={SPEI_MAX}
            step={0.01}
            value={newSPEIDisplayVal}
            disabled={originalSPEI == null}
            onPointerDownCapture={(e) => e.stopPropagation()}
            onClickCapture={(e) => e.stopPropagation()}
            onChange={(e) => {
              const n = parseFloat(e.target.value)
              if (Number.isFinite(n)) {
                const clamped = Math.max(SPEI_MIN, Math.min(SPEI_MAX, n))
                setNewSPEI(clamped)
              }
            }}
            style={{ width: 110, padding: '6px 8px', border: '1px solid #ccc', borderRadius: 6 }}
          />
        </div>

        {/* 原生 range 滑块，保证可拖动；拖动时暂时禁用地图操作 */}
        <div
          className="af-spei-slider-wrap"
          onPointerDown={(e) => {
            slidingRef.current = true
            e.stopPropagation()
            disableViewNav()
          }}
          onPointerUp={(e) => {
            slidingRef.current = false
            e.stopPropagation()
            restoreViewNav()
          }}
          onPointerLeave={() => {
            if (slidingRef.current) {
              slidingRef.current = false
              restoreViewNav()
            }
          }}
          onMouseDown={(e) => {
            slidingRef.current = true
            e.stopPropagation()
            disableViewNav()
          }}
          onMouseUp={(e) => {
            slidingRef.current = false
            e.stopPropagation()
            restoreViewNav()
          }}
        >
          <input
            type="range"
            min={SPEI_MIN}
            max={SPEI_MAX}
            step={0.01}
            value={newSPEIDisplayVal}
            disabled={originalSPEI == null}
            onChange={(e) => {
              const n = parseFloat(e.target.value)
              if (Number.isFinite(n)) {
                const clamped = Math.max(SPEI_MIN, Math.min(SPEI_MAX, n))
                setNewSPEI(clamped)
              }
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            style={{ width: '100%', minWidth: 180, cursor: 'pointer' }}
          />
        </div>

        {/* Expected impact：放在 slider 正下方 */}
        <div style={{ marginTop: 10, fontSize: 16 }}>
          <b>Expected impact:</b>{' '}
          {originalSPEI == null
            ? '—'
            : (() => {
                const cappedPct = Math.max(-100, impactPct)
                if (cappedPct > 0) return `Exports ↑ ${cappedPct.toFixed(1)}%`
                if (cappedPct < 0) return `Exports ↓ ${Math.abs(cappedPct).toFixed(1)}%`
                return 'Exports — 0%'
              })()}
        </div>

        <div style={{ marginTop: 6, opacity: 0.7, fontSize: 12 }}>
          Applies to <b>export</b> flows only (origin column).
        </div>

        {/* Simulations: observed / simulated 切换 */}
        <div style={{ marginTop: 12, marginBottom: 8, borderTop: '1px solid #eee', paddingTop: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>Simulations: extreme weather events</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`af-flow-mode-option ${flowDisplayMode === 'observed' ? 'af-flow-mode-option--active' : ''}`}
              onClick={() => setFlowDisplayModeAndStore('observed')}
              style={{ flex: 1 }}
            >
              <span className="af-flow-mode-icon" aria-hidden>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </span>
              Observed
            </button>
            <button
              type="button"
              className={`af-flow-mode-option ${flowDisplayMode === 'simulated' ? 'af-flow-mode-option--active' : ''}`}
              onClick={() => setFlowDisplayModeAndStore('simulated')}
              style={{ flex: 1 }}
            >
              <span className="af-flow-mode-icon" aria-hidden>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 20V10"/><path d="M12 20V4"/><path d="M6 20v-6"/></svg>
              </span>
              Simulated
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default Widget

/* ================= DOM helpers ================= */

function clearOverlay(container: HTMLDivElement | null) {
  if (!container) return
  while (container.firstChild) container.removeChild(container.firstChild)
}

function drawLinesToOverlay(
  container: HTMLDivElement | null,
  view: __esri.View,
  originX: number,
  originY: number,
  allFlows: FlowWithDir[],
  targetMap: Record<string, __esri.Point>,
  _maxValBase: number,
  impactFracSigned: number
) {
  clearOverlay(container)
  if (!container || !allFlows.length) return

  /* 出口：impact 正=出口增加→线变粗，负=出口减少→线变细。用 (1 + impact) 并 clamp≥0，且放大 1.5 倍使变化更明显 */
  const impactForDisplay = impactFracSigned * 1.5
  const exportMultiplier = (impact: number) => Math.max(0, 1 + impact)

  /* 分开归一化：export 和 import 各用自己的原始 max，互不影响 */
  const exportFlows = allFlows.filter((f) => f.dir === 'export')
  const importFlows = allFlows.filter((f) => f.dir === 'import')

  /* 用原始值（不缩放）的 max 归一化，这样 slider 变小时 t 变小 → 线变细 → 消失 */
  const maxExportVal = Math.max(1e-9, ...exportFlows.map((f) => f.value))
  const maxImportVal = Math.max(1e-9, ...importFlows.map((f) => f.value))

  allFlows.forEach((flow) => {
    const tgtPt = targetMap[flow.partner]
    if (!tgtPt) return

    const partnerScreen = (view as any).toScreen(tgtPt) as { x: number; y: number }

    let fromX: number, fromY: number, toX: number, toY: number
    if (flow.dir === 'import') {
      fromX = originX
      fromY = originY
      toX = partnerScreen.x
      toY = partnerScreen.y
    } else {
      fromX = partnerScreen.x
      fromY = partnerScreen.y
      toX = originX
      toY = originY
    }

    const dx = toX - fromX
    const dy = toY - fromY
    const len = Math.sqrt(dx * dx + dy * dy)
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI

    const renderVal = flow.dir === 'export' ? flow.value * exportMultiplier(impactForDisplay) : flow.value

    /* 出口流下降 100% 时(renderVal≤0)不画线，让 flow 消失 */
    if (flow.dir === 'export' && renderVal <= 0) return

    const MAX_THICKNESS_PX = 10
    const MIN_THICKNESS_PX = 1.5

    /* 各自用自己的 max 归一化，export 和 import 互不影响 */
    const maxForThisFlow = flow.dir === 'export' ? maxExportVal : maxImportVal
    const t = Math.max(0, Math.min(1, renderVal / maxForThisFlow))
    const widthPx = MIN_THICKNESS_PX + t * (MAX_THICKNESS_PX - MIN_THICKNESS_PX)

    const isExport = flow.dir === 'export'
    const isBoth = flow.both

    const el = document.createElement('div')
    el.className = `af-line ${isBoth ? 'af-both' : isExport ? 'af-export' : 'af-import'}`

    el.style.position = 'absolute'
    el.style.top = `${fromY}px`
    el.style.left = `${fromX}px`
    el.style.width = `${len}px`
    el.style.height = `${widthPx}px`
    el.style.transformOrigin = '0 50%'
    el.style.transform = `rotate(${angle}deg)`
    el.style.borderRadius = '2px'
    el.style.pointerEvents = 'none'

    container.appendChild(el)
  })
}