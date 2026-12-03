import {
  ASSET_TYPE_LABEL,
  ASSET_TYPES,
  amountInputFromCents,
  canManageAsset,
  centsFromAmountInput,
  type AssetDetail,
  type AssetType,
  type CreateAssetInput,
  type UpdateAssetInput,
} from "@tekzaya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import {
  assetKeys,
  createAsset,
  listAssetLocations,
  listAssetPeople,
  updateAsset,
} from "../api/assets";
import { ApiRequestError } from "../api/client";
import { areaKeys, listAreas } from "../api/tickets";
import { useAuth } from "../auth/AuthContext";
import { AssetPhotosField } from "./assets";
import { Modal } from "./Modal";
import { MoneyInput } from "./MoneyInput";
import { oneOf } from "../lib/oneOf";

/** Lo que se edita, todo como texto: así un campo vacío es "" y no `undefined`. */
interface Draft {
  name: string;
  type: AssetType;
  brand: string;
  model: string;
  serial: string;
  areaId: string;
  usedByAreaId: string;
  custodianId: string;
  location: string;
  purchaseDate: string;
  purchaseCost: string;
  warrantyUntil: string;
  photoIds: string[];
}

function draftOf(asset: AssetDetail | null, defaultAreaId: string): Draft {
  return {
    name: asset?.name ?? "",
    type: asset?.type ?? "laptop",
    brand: asset?.brand ?? "",
    model: asset?.model ?? "",
    serial: asset?.serial ?? "",
    areaId: asset?.areaId ?? defaultAreaId,
    usedByAreaId: asset?.usedByAreaId ?? "",
    custodianId: asset?.custodianId ?? "",
    location: asset?.location ?? "",
    purchaseDate: asset?.purchaseDate ?? "",
    purchaseCost: asset?.purchaseCost != null ? amountInputFromCents(asset.purchaseCost) : "",
    warrantyUntil: asset?.warrantyUntil ?? "",
    photoIds: asset?.photoIds ?? [],
  };
}

/** Hoy en la zona de quien edita, como "YYYY-MM-DD"; el servidor lo vuelve a mirar con la de la empresa. */
function localToday(): string {
  const now = new Date();

  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const OPTIONAL_TEXT = ["brand", "model", "serial", "usedByAreaId", "custodianId", "purchaseDate", "warrantyUntil"] as const;

/**
 * Al editar solo viaja lo que cambió; un opcional vaciado va como `null` para que el servidor lo quite.
 * Cambiar la ubicación es lo que deja el paso "movido" en la línea de tiempo.
 */
export function AssetFormModal({
  open,
  asset,
  currency,
  onClose,
  onSaved,
}: {
  open: boolean;
  /** Moneda configurada por el administrador; los montos se guardan en ella. */
  currency: string;
  /** `null` para dar de alta uno nuevo. */
  asset: AssetDetail | null;
  onClose: () => void;
  onSaved: (asset: AssetDetail) => void;
}) {
  const { me } = useAuth();
  const [draft, setDraft] = useState<Draft>(() => draftOf(asset, me?.areaId ?? ""));
  const [error, setError] = useState<string | null>(null);
  /** El servidor rechaza una serie repetida: se avisa debajo de su campo. */
  const [serialError, setSerialError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // Cada apertura parte de los datos actuales; patrón de React para ajustar
  // estado cuando cambia una prop, sin efecto de por medio.
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (open) {
      setDraft(draftOf(asset, me?.areaId ?? ""));
      setError(null);
      setSerialError(null);
    }
  }

  const { data: areas = [] } = useQuery({ queryKey: areaKeys.all, queryFn: listAreas, enabled: open });

  const { data: locations = [] } = useQuery({
    queryKey: assetKeys.locations(),
    queryFn: listAssetLocations,
    enabled: open,
  });

  // La persona a cargo sale del área que usa el equipo; sin ella, de toda la empresa.
  const peopleArea = draft.usedByAreaId || "";

  const { data: people = [] } = useQuery({
    queryKey: assetKeys.people(peopleArea),
    queryFn: () => listAssetPeople(peopleArea),
    enabled: open,
  });

  // Solo las áreas que quien edita puede gestionar; el servidor lo vuelve a mirar.
  const manageable = areas.filter((area) => me && canManageAsset(me, { areaId: area.id }));
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  const save = useMutation({
    mutationFn: async () => {
      if (draft.purchaseDate && draft.purchaseDate > localToday()) throw new Error("La fecha de compra no puede ser futura");

      if (draft.purchaseDate && draft.warrantyUntil && draft.warrantyUntil < draft.purchaseDate) {
        throw new Error("La garantía no puede vencer antes de la compra");
      }

      let cost: number | null = null;

      if (draft.purchaseCost.trim()) {
        try {
          cost = centsFromAmountInput(draft.purchaseCost);
        } catch {
          throw new Error("Revisa el costo de compra: escríbelo como 1,234.50");
        }
      }

      if (!asset) {
        const input: CreateAssetInput = {
          name: draft.name.trim(),
          type: draft.type,
          areaId: draft.areaId,
          location: draft.location.trim(),
          purchaseCost: cost ?? undefined,
          photoIds: draft.photoIds.length ? draft.photoIds : undefined,
        };

        for (const key of OPTIONAL_TEXT) {
          const value = draft[key].trim();

          if (value) input[key] = value;
        }

        return createAsset(input);
      }

      const before = draftOf(asset, asset.areaId);
      const input: UpdateAssetInput = {};

      if (draft.name.trim() !== before.name) input.name = draft.name.trim();

      if (draft.type !== before.type) input.type = draft.type;

      if (draft.areaId !== before.areaId) input.areaId = draft.areaId;

      if (draft.location.trim() !== before.location) input.location = draft.location.trim();

      if (draft.purchaseCost.trim() !== before.purchaseCost) input.purchaseCost = cost;

      if (draft.photoIds.join() !== before.photoIds.join()) input.photoIds = draft.photoIds;

      for (const key of OPTIONAL_TEXT) {
        const value = draft[key].trim();

        if (value !== before[key]) input[key] = value || null;
      }

      return updateAsset(asset.id, input);
    },
    onSuccess: onSaved,
    onError: (cause) => {
      if (cause instanceof ApiRequestError && cause.code === "serial_taken") {
        setError(null);
        setSerialError(cause.message);
      } else setError(cause.message);
    },
  });

  const valid = draft.name.trim().length > 0 && draft.location.trim().length > 0 && draft.areaId !== "";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={asset ? `Editar ${asset.name}` : "Nuevo activo"}
      wide
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => save.mutate()}
            disabled={!valid || save.isPending || uploading}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {save.isPending ? "Guardando…" : asset ? "Guardar cambios" : "Dar de alta"}
          </button>
        </>
      }
    >
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red">
          {error}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Nombre" className="sm:col-span-2">
          {(id) => (
            <input id={id} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="Laptop Dell Latitude 5440, Impresora de Ventas…" className={INPUT} />
          )}
        </Labeled>
        <Labeled label="Tipo">
          {(id) => (
            <select id={id} value={draft.type} onChange={(e) => set("type", oneOf(ASSET_TYPES, e.target.value) ?? draft.type)} className={INPUT}>
              {ASSET_TYPES.map((type) => (
                <option key={type} value={type}>
                  {ASSET_TYPE_LABEL[type]}
                </option>
              ))}
            </select>
          )}
        </Labeled>
        <Labeled label="Área responsable" hint="La que lo mantiene">
          {(id) => (
            <select id={id} value={draft.areaId} onChange={(e) => set("areaId", e.target.value)} className={INPUT}>
              {!manageable.some((area) => area.id === draft.areaId) && <option value="">Elige un área</option>}
              {manageable.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
          )}
        </Labeled>
        <Labeled label="Marca">
          {(id) => <input id={id} value={draft.brand} onChange={(e) => set("brand", e.target.value)} className={INPUT} />}
        </Labeled>
        <Labeled label="Modelo">
          {(id) => <input id={id} value={draft.model} onChange={(e) => set("model", e.target.value)} className={INPUT} />}
        </Labeled>
        <Labeled label="Número de serie" error={serialError}>
          {(id) => (
            <input
              id={id}
              value={draft.serial}
              onChange={(e) => {
                set("serial", e.target.value);
                setSerialError(null);
              }}
              aria-invalid={serialError ? true : undefined}
              aria-describedby={serialError ? `${id}-error` : undefined}
              className={serialError ? INPUT.replace("border-[var(--content-border)]", "border-red") : INPUT}
            />
          )}
        </Labeled>
        <Labeled label="Ubicación">
          {(id) => (
            <>
              <input id={id} list={`${id}-places`} value={draft.location} onChange={(e) => set("location", e.target.value)} placeholder="Piso 1 · Ventas" className={INPUT} />
              <datalist id={`${id}-places`}>
                {locations.map((place) => (
                  <option key={place} value={place} />
                ))}
              </datalist>
            </>
          )}
        </Labeled>
        <Labeled label="Área que lo usa" hint="Si no es la responsable">
          {(id) => (
            <select
              id={id}
              value={draft.usedByAreaId}
              onChange={(e) => setDraft((current) => ({ ...current, usedByAreaId: e.target.value, custodianId: "" }))}
              className={INPUT}
            >
              <option value="">La misma área responsable</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
          )}
        </Labeled>
        <Labeled label="Persona a cargo">
          {(id) => (
            <select id={id} value={draft.custodianId} onChange={(e) => set("custodianId", e.target.value)} className={INPUT}>
              <option value="">Nadie en concreto</option>
              {/* Al editar, quien ya lo tenía sigue en la lista aunque sea de otra área. */}
              {asset?.custodian && !people.some((person) => person.id === asset.custodian!.id) && (
                <option value={asset.custodian.id}>{asset.custodian.name}</option>
              )}
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          )}
        </Labeled>
        <Labeled label="Fecha de compra">
          {(id) => <input id={id} type="date" max={localToday()} value={draft.purchaseDate} onChange={(e) => set("purchaseDate", e.target.value)} className={INPUT} />}
        </Labeled>
        <Labeled label="Costo de compra" hint="Opcional">
          {(id) => (
            <MoneyInput
              id={id}
              value={draft.purchaseCost}
              onChange={(value) => set("purchaseCost", value)}
              currency={currency}
              placeholder="1,129.00"
            />
          )}
        </Labeled>
        <Labeled label="Garantía hasta">
          {(id) => <input id={id} type="date" min={draft.purchaseDate || undefined} value={draft.warrantyUntil} onChange={(e) => set("warrantyUntil", e.target.value)} className={INPUT} />}
        </Labeled>
        <Labeled label="Fotos" hint="Opcional · la primera es la portada" className="sm:col-span-2">
          {(id) => (
            <AssetPhotosField
              id={id}
              value={draft.photoIds}
              onChange={(photoIds) => set("photoIds", photoIds)}
              onUploading={setUploading}
              onError={setError}
            />
          )}
        </Labeled>
      </div>
    </Modal>
  );
}

const INPUT =
  "w-full rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent";

function Labeled({
  label,
  hint,
  error,
  className = "",
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();

  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 flex items-baseline gap-1.5 text-xs font-medium text-[var(--content-ink-dim)]">
        {label}
        {hint && <span className="font-normal opacity-70">· {hint}</span>}
      </label>
      {children(id)}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red">
          {error}
        </p>
      )}
    </div>
  );
}
