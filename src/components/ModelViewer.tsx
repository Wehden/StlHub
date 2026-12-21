"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SavedStlCheck, type CheckTarget } from "./SavedStlCheck";
import type { StlCheck } from "@/lib/stlCheck";
import { SurfaceLocator } from "./SurfaceLocator";
import { LayerPreview } from "./LayerPreview";
import { PrintCheck, printCheck } from "./PrintCheck";
import { viewerStl } from "@/lib/stlAscii";
import { wallSpots } from "@/lib/wallSpots";
import type { MeshReport } from "@/lib/types";
import type { OperationReport } from "@/lib/meshOperations";
import { Canvas } from "@react-three/fiber";
import { Bounds, OrbitControls } from "@react-three/drei";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { Color, SRGBColorSpace, Vector3, type BufferGeometry } from "three";
import { SectionInspector, SpotInspector } from "./SectionInspector";
import type { ColorPreview } from "@/lib/preview";

type Part = { geometry: BufferGeometry; color: Color; opacity: number };

export type PreviewStatus = "loading" | "ready" | "failed";
export type PreviewDraw = (status: PreviewStatus, geometry?: BufferGeometry) => void;
type ViewerProps = {
  onPreviewStatus?: PreviewDraw;
  layerVersion?: { id: string; version: number };
  report?: MeshReport | OperationReport | StlCheck;
  checkTarget?: CheckTarget;
  repair?: ReactNode;
  thicken?: ReactNode;
  url: string;
  colorUrl?: string;
  showMeasurements?: boolean;
  previewSide?: "Before" | "After";
};

function savedMeasurements(geometry: BufferGeometry) {
  const vertices = geometry.getAttribute("position")?.count;
  if (!vertices || vertices % 3 !== 0) throw new Error("Incomplete STL triangles");
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) throw new Error("Missing STL bounds");
  const dimensions = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  if (!dimensions.every(Number.isFinite)) throw new Error("Invalid STL bounds");
  const short = dimensions.map(value => Number(value < 1 ? value.toPrecision(3) : value.toFixed(1)));
  const precise = dimensions.map((value, i) => `${"XYZ"[i]} ${Number(value.toPrecision(6))}`).join(" · ");
  const triangles = vertices / 3;
  return {
    size: `X × Y × Z ${dimensions.some((v,i) => short[i] !== v) ? "≈" : "·"} ${short.join(" × ")} mm`,
    detail: `${precise} mm · ${triangles.toLocaleString()} ${triangles === 1 ? "triangle" : "triangles"}`,
  };
}

// STLLoader can return an empty geometry or triangles that collapse to a line.
// A bad preview must never count as a visual comparison.
function checkPreview(geometry: BufferGeometry) {
  const positions = geometry.getAttribute("position");
  const normals = geometry.getAttribute("normal");
  if (!positions?.count || positions.count % 3 || normals?.count !== positions.count ||
      !positions.array.every(Number.isFinite) || !normals.array.every(Number.isFinite))
    throw new Error("Incomplete preview");
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < positions.count; i += 3) {
    a.fromBufferAttribute(positions, i);
    b.fromBufferAttribute(positions, i + 1).sub(a);
    c.fromBufferAttribute(positions, i + 2).sub(a);
    if (b.cross(c).lengthSq() > 0) return;
  }
  throw new Error("Empty preview");
}

function LoadedViewer({ url, repair, thicken, colorUrl, showMeasurements, previewSide, report, layerVersion, checkTarget, onPreviewStatus }: ViewerProps) {
  const rendered = useRef(false);
  const focusResult = useRef(false);
  const keepSource = !!layerVersion || !!checkTarget;
  const activeCanvas = useRef<HTMLCanvasElement | null>(null);
  const observeCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!onPreviewStatus || !canvas) return;
    activeCanvas.current = canvas;
    const lost = () => onPreviewStatus("failed");
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      activeCanvas.current = null;
      canvas.removeEventListener("webglcontextlost", lost);
    };
  }, [onPreviewStatus]);
  const [measurements, setMeasurements] = useState<string | ReturnType<typeof savedMeasurements>>("Measuring…");
  const [saved, setSaved] = useState<BufferGeometry | null>(null);
  const [source, setSource] = useState<ArrayBuffer | null>(null);
  // A facet ordinal is meaningful only for the exact checked buffer, even
  // if the same version is loaded again. Never locate it on the color proxy.
  const [located, setLocated] = useState<{ geometryId: string; result: StlCheck }>();
  const [reset, setReset] = useState(0);
  const [inspect, setInspect] = useState(false);
  const [spots, setSpots] = useState<Float32Array | null>(null);
  const [failed, setFailed] = useState(false);
  const canInspect = !!(report && printCheck(report).thin && saved);
  const active = canInspect && inspect;
  useEffect(() => {
    if (!active || !saved) return;
    const controller = new AbortController();
    wallSpots(saved.getAttribute("position").array as Float32Array, controller.signal)
      .then(({ points }) => {
        if (!controller.signal.aborted) setSpots(new Float32Array(points.flat()));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, saved]);
  const [parts, setParts] = useState<Part[]>([]);
  const [status, setStatus] = useState("Loading model…");
  useEffect(() => {
    const controller = new AbortController();
    const geometries: BufferGeometry[] = [];
    const loader = new STLLoader();
    function parse(data: ArrayBuffer) {
      const geometry = loader.parse(viewerStl(data));
      geometries.push(geometry);
      return geometry;
    }
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal, redirect: onPreviewStatus ? "error" : "follow" });
        if (!response.ok) throw new Error('STL unavailable');
        const data = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        const geometry = parse(data);
        if (onPreviewStatus) checkPreview(geometry);
        // Color parts can differ from the printable STL. Measure only the download.
        if (showMeasurements || previewSide) {
          setMeasurements(savedMeasurements(geometry));
          setSaved(geometry);
          if (keepSource) setSource(data);
        }
        setParts([{ geometry, color: new Color('#80afe0'), opacity: 1 }]);
        setStatus(colorUrl ? 'Loading colors…' : '');
      } catch {
        if (!controller.signal.aborted) {
          setSaved(null);
          setMeasurements("Size unavailable");
          setStatus("Unable to load this model.");
          onPreviewStatus?.("failed");
        }
        return;
      }
      if (!colorUrl) return;
      try {
        const response = await fetch(colorUrl, { signal: controller.signal });
        if (!response.ok) throw new Error('Color preview unavailable');
        const preview: ColorPreview = await response.json();
        if (controller.signal.aborted) return;
        setParts(preview.parts.map(part => ({
          geometry: parse(Uint8Array.from(atob(part.stl), c => c.charCodeAt(0)).buffer),
          color: new Color().setRGB(part.color[0], part.color[1], part.color[2], SRGBColorSpace),
          opacity: part.color[3],
        })));
        setStatus('');
      } catch {
        if (!controller.signal.aborted) setStatus('Color preview unavailable · showing printable mesh');
      }
    }
    void load();
    return () => {
      controller.abort();
      for (const geometry of geometries) geometry.dispose();
    };
  }, [url, colorUrl, showMeasurements, previewSide, keepSource, onPreviewStatus]);

  const visible = active && saved ? [{ geometry: saved, color: new Color("#80afe0"), opacity: 1 }] : parts;
  return (
    <div className="flex h-full w-full flex-col">
      <div className={showMeasurements ? "relative h-[clamp(200px,42dvh,560px)] lg:h-[clamp(300px,calc(100dvh-390px),700px)]" : "relative min-h-0 flex-1"}>
        <Canvas ref={observeCanvas} key={reset} frameloop="demand" shadows camera={{ position: [120, 100, 120], up: [0, 0, 1], fov: 40 }}>
          <color attach="background" args={["#111318"]} />
          <ambientLight intensity={1.15} />
          <directionalLight position={[80, 120, 60]} intensity={1.9} castShadow />
          <directionalLight position={[-80, -40, -60]} intensity={0.85} />
          {visible.length > 0 && (
            <Bounds key={visible.map(p => p.geometry.uuid).join(',')} fit clip observe margin={1.28}>
              {visible.map(part => (
                <mesh key={part.geometry.uuid} geometry={part.geometry} castShadow receiveShadow
                  onAfterRender={renderer => {
                    if (!onPreviewStatus || rendered.current || renderer.domElement !== activeCanvas.current ||
                        renderer.getContext().isContextLost()) return;
                    rendered.current = true;
                    onPreviewStatus("ready", part.geometry);
                  }}>
                  <meshStandardMaterial color={part.color} opacity={part.opacity} transparent={part.opacity < 1} roughness={0.65} metalness={0} />
                </mesh>
              ))}
            </Bounds>
          )}
          {active && spots && spots.length > 0 && (
            <points renderOrder={1}>
              <bufferGeometry>
                <bufferAttribute attach="attributes-position" args={[spots, 3]} />
              </bufferGeometry>
              {/* Keep each marker round and just above the surface, with its back hidden by the STL. */}
              <shaderMaterial
                depthWrite={false}
                vertexShader={`
                  void main() {
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
                    gl_Position.z -= 0.00003 * gl_Position.w;
                    gl_PointSize = 8.;
                  }
                `}
                fragmentShader={`
                  void main() {
                    float radius = length(gl_PointCoord - vec2(.5));
                    if (radius > .5) discard;
                    gl_FragColor = radius > .35 ? vec4(.25,.12,.01,1.) : vec4(1.,.8,.12,1.);
                  }
                `}
              />
            </points>
          )}
          <OrbitControls makeDefault enableDamping dampingFactor={0.1} />
        </Canvas>
        {saved && <button type="button" className="absolute right-2 top-2 rounded-md bg-black/60 px-3 py-2 text-xs text-neutral-200 hover:text-white" onClick={() => {
          activeCanvas.current = null;
          rendered.current = false;
          onPreviewStatus?.("loading");
          setReset(n => n + 1);
        }}>Reset view</button>}
        {status && <p role="status" className="pointer-events-none absolute bottom-3 left-3 right-3 text-center text-xs text-neutral-400">{status}</p>}
      </div>
      {(showMeasurements || previewSide) && (
        <div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-neutral-300 ${previewSide ? "min-h-24" : ""}`}>
          {typeof measurements === "string" ?
            <p role="status">{previewSide ? null : "Saved STL · "}{measurements}</p> :
            <details className="max-w-full break-words">
              <summary className="cursor-pointer py-2">{previewSide ? "Mesh details" : measurements.size}</summary>
              <p className="pb-2">{previewSide ? null : "Saved STL · "}{measurements.detail}. STL units assumed to be mm.</p>
            </details>}
          {saved && source && checkTarget && !(report && "schema" in report) &&
            <SavedStlCheck key={saved.uuid + checkTarget.disabled} source={source}
              target={{ ...checkTarget, onResult: result => {
                setLocated({ geometryId: saved.uuid, result });
                checkTarget.onResult(result);
              } }}
              onFocusResult={() => { focusResult.current = true; }} faces={saved.getAttribute("position").count / 3} />}
          {saved && source && layerVersion && <LayerPreview geometry={saved} generation={layerVersion.id} version={layerVersion.version} source={source} />}
          {saved && <SectionInspector key={saved.uuid} geometry={saved} previewSide={previewSide} />}
        </div>
      )}
      {report && <PrintCheck report={report} openingRisk={checkTarget?.openingRisk} repair={repair} thicken={thicken} headingRef={heading => {
        if (heading && focusResult.current && "schema" in report) {
          focusResult.current = false;
          heading.focus();
        }
      }} locate={saved && checkTarget && !checkTarget.disabled && !previewSide && located?.geometryId === saved.uuid &&
        "schema" in report && !report.flat && located.result.quality === report.quality && report.quality.surface_examples &&
        <SurfaceLocator key={saved.uuid} geometry={saved} examples={report.quality.surface_examples}
          count={report.quality.surface_components} />}
      inspect={canInspect && (
        <button className={thicken ? "min-h-11 text-sm text-amber-100 underline underline-offset-4"
          : "rounded-md border border-amber-300/60 min-h-11 px-3 py-1 text-sm text-amber-100 hover:bg-amber-400/10"} aria-pressed={active}
          onClick={() => { setInspect(!active); setFailed(false); setSpots(null); }}>
          {active ? "Hide" : "Show"} <span className={thicken ? "sr-only" : undefined}>thin </span>spots
        </button>
      )} />}
      {active && <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <p role="status" className="min-w-40 flex-1 text-xs text-amber-200">
        {failed ? "Couldn’t locate spots on this STL." : !spots ? "Checking the saved STL…" : spots.length ?
          `${spots.length / 3} yellow dots · Surfaces less than 0.4 mm apart in a new sample.` : "A fresh sample missed the flagged spots. Check the layers in your slicer."}
        </p>
        {saved && spots && spots.length > 0 && <SpotInspector geometry={saved} spots={spots} />}
      </div>}
    </div>
  );
}

export function ModelViewer({ url, repair, thicken, colorUrl, showMeasurements, previewSide, report, layerVersion, checkTarget, onPreviewStatus }: Omit<ViewerProps, "url"> & { url: string | null }) {
  if (!url) {
    return (
      <div className="flex min-h-56 items-center justify-center text-sm text-neutral-500">
        No model yet — ask the chat to design something.
      </div>
    );
  }
  return <LoadedViewer checkTarget={checkTarget} repair={repair} thicken={thicken} onPreviewStatus={onPreviewStatus} key={url + (layerVersion?.id ?? "")} layerVersion={layerVersion} report={report} url={url} colorUrl={colorUrl} showMeasurements={showMeasurements} previewSide={previewSide} />;
}
