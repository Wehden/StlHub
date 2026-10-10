"use client";

import { Suspense, useEffect } from "react";
import { Canvas, useLoader } from "@react-three/fiber";
import { Bounds, OrbitControls } from "@react-three/drei";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import type { BufferGeometry } from "three";

function StlMesh({ url }: { url: string }) {
  const geometry = useLoader(STLLoader, url) as BufferGeometry;
  useEffect(() => () => { useLoader.clear(STLLoader, url); }, [url]);
  return (
    <mesh geometry={geometry} castShadow receiveShadow>
      <meshStandardMaterial color="#6d8dfa" roughness={0.45} metalness={0.15} />
    </mesh>
  );
}

export function ModelViewer({ url }: { url: string | null }) {
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-neutral-500">
        No model yet — ask the chat to design something.
      </div>
    );
  }

  return (
    <Canvas key={url} shadows camera={{ position: [120, 100, 120], fov: 40 }}>
      <color attach="background" args={["#111318"]} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[80, 120, 60]} intensity={1.1} castShadow />
      <directionalLight position={[-80, -40, -60]} intensity={0.3} />
      <Suspense fallback={null}>
        <Bounds fit clip observe margin={1.3}>
          <StlMesh url={url} />
        </Bounds>
      </Suspense>
      <OrbitControls makeDefault enableDamping dampingFactor={0.1} />
    </Canvas>
  );
}
