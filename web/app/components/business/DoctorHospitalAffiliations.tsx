
'use client';

import { useEffect, useId, useRef, useState } from 'react';

import type { UserRole } from '@/app/auth-session';
import { canSetHealthcarePreferredHospital } from '@/app/erp-role-access';

import StatusBadge from '@/app/components/business/StatusBadge';
import Button from '@/app/components/ui/Button';
import ConfirmDialog from '@/app/components/ui/ConfirmDialog';
import Input from '@/app/components/ui/Input';
import Loading from '@/app/components/ui/Loading';

import {
  listDoctorHospitalAffiliations,
  setPreferredHospital,
  type HealthcareAffiliationListQuery,
  type HealthcareAffiliationListResponse,
  type HealthcareAffiliationStatus,
  type HealthcareDoctorHospitalAffiliation,
} from '@/services/healthcare-affiliations';

import {
  getApiErrorMessage,
  getApiErrorStatus,
} from '@/services/errors';

type Props = {
  doctorId: string;
  doctorIsActive: boolean;
  role: UserRole | null | undefined;
  onMutationPendingChange?: (pending: boolean) => void;
  onMutationSettled?: (doctorId: string) => Promise<void>;
};

type LoadResult =
  | {
    key: string;
    status: 'success';
    data: HealthcareAffiliationListResponse;
  }
  | {
    key: string;
    status: 'error';
    message: string;
  };

const PAGE_SIZE = 10;

export default function DoctorHospitalAffiliations(
  props: Props,
) {
  return (
    <AffiliationsContent
      key={props.doctorId}
      {...props}
    />
  );
}

function AffiliationsContent({
  doctorId,
  doctorIsActive,
  role,
  onMutationPendingChange,
  onMutationSettled,
}: Props) {

  const headingId = useId();

  const [query, setQuery] =
    useState<HealthcareAffiliationListQuery>({
      page: 1,
      pageSize: PAGE_SIZE,
      status: 'ALL',
    });

  const [searchInput, setSearchInput] = useState('');
  const [attempt, setAttempt] = useState(0);

  const [pendingAffiliation, setPendingAffiliation] =
    useState<HealthcareDoctorHospitalAffiliation | null>(null);

  const [saving, setSaving] = useState(false);
  const [mutationDenied, setMutationDenied] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const mountedRef = useRef(false);
  const savingRef = useRef(false);

  const pendingRef =
    useRef<HealthcareDoctorHospitalAffiliation | null>(null);

  const canSetPreference =
    canSetHealthcarePreferredHospital(role) &&
    !mutationDenied;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);


  const [result, setResult] =
    useState<LoadResult | null>(null);

  const requestKey = JSON.stringify([
    doctorId,
    query,
    attempt,
  ]);

  const currentResult =
    result?.key === requestKey ? result : null;

  const loading = currentResult === null;

  const data =
    currentResult?.status === 'success'
      ? currentResult.data
      : null;

  useEffect(() => {
    let active = true;

    async function loadAffiliations() {
      try {
        const response =
          await listDoctorHospitalAffiliations(
            doctorId,
            query,
          );

        if (active) {
          setResult({
            key: requestKey,
            status: 'success',
            data: response,
          });
        }
      } catch (error: unknown) {
        if (active) {
          setResult({
            key: requestKey,
            status: 'error',
            message: getApiErrorMessage(
              error,
              'No fue posible cargar las afiliaciones.',
            ),
          });
        }
      }
    }

    void loadAffiliations();

    return () => {
      active = false;
    };
  }, [doctorId, query, requestKey]);

  function changeStatus(
    status: HealthcareAffiliationStatus,
  ) {
    if (savingRef.current || pendingRef.current) return;

    setQuery((current) => ({
      ...current,
      status,
      page: 1,
    }));

    setAttempt((current) => current + 1);
  }

  function applySearch() {
    if (savingRef.current || pendingRef.current) return;

    const search = searchInput.trim();

    setQuery((current) => ({
      page: 1,
      pageSize: current.pageSize,
      status: current.status,
      ...(search ? { search } : {}),
    }));

    setAttempt((current) => current + 1);
  }

  function changePage(page: number) {
    if (savingRef.current || pendingRef.current) return;

    setQuery((current) => ({
      ...current,
      page,
    }));

    setAttempt((current) => current + 1);
  }

  function retry() {
    if (savingRef.current || pendingRef.current) return;

    setAttempt((current) => current + 1);
  }

  function isEligible(
    affiliation: HealthcareDoctorHospitalAffiliation,
  ): boolean {
    return (
      canSetPreference &&
      doctorIsActive &&
      affiliation.doctorId === doctorId &&
      affiliation.isActive &&
      affiliation.hospital.isActive &&
      !affiliation.isPreferred
    );
  }

  function openPreferenceDialog(
    affiliation: HealthcareDoctorHospitalAffiliation,
  ) {
    if (
      savingRef.current ||
      loading ||
      !isEligible(affiliation)
    ) {
      return;
    }

    setFeedback(null);
    pendingRef.current = affiliation;
    setPendingAffiliation(affiliation);
  }

  function closePreferenceDialog() {
    if (savingRef.current) return;

    pendingRef.current = null;
    setPendingAffiliation(null);
  }

  async function confirmPreference() {
    const target = pendingRef.current;

    if (
      !target ||
      savingRef.current ||
      loading ||
      !isEligible(target)
    ) {
      return;
    }

    savingRef.current = true;
    pendingRef.current = null;

    setSaving(true);
    onMutationPendingChange?.(true);
    setFeedback(null);

    try {
      await setPreferredHospital(target.id);

      if (!mountedRef.current) return;

      setFeedback({
        type: 'success',
        message:
          'El servidor confirmó el cambio de hospital preferido.',
      });
    } catch (error: unknown) {
      if (!mountedRef.current) return;

      const status = getApiErrorStatus(error);

      let message: string;

      switch (status) {
        case 401:
          message =
            'La sesión ya no es válida. Verifica tu sesión.';
          break;

        case 403:
          setMutationDenied(true);
          message =
            'No tienes permisos para modificar el hospital preferido.';
          break;

        case 404:
          message =
            'La afiliación ya no está disponible.';
          break;

        case 409:
          message =
            'El estado de la afiliación cambió. Revisa los datos actualizados.';
          break;

        default:
          message =
            'No fue posible confirmar el resultado de la operación. Revisa el estado actualizado antes de volver a intentarlo.';
          break;
      }

      setFeedback({
        type: 'error',
        message,
      });

    } finally {
      try {
        if (mountedRef.current) {
          await onMutationSettled?.(doctorId);
        }
      } finally {
        savingRef.current = false;

        if (mountedRef.current) {
          setSaving(false);
          setPendingAffiliation(null);
          setAttempt((current) => current + 1);
        }

        onMutationPendingChange?.(false);
      }
    }

  }

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-4 border-t border-gray-200 pt-5"
    >
      <div>
        <h3
          id={headingId}
          className="text-lg font-semibold text-gray-900"
        >
          Hospitales relacionados
        </h3>

        <p className="mt-1 text-sm text-gray-600">
          Consulta las afiliaciones y el hospital
          preferido del médico.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-gray-700">
          Estado de afiliación

          <select
            value={query.status}
            disabled={saving || pendingAffiliation !== null}
            onChange={(event) =>
              changeStatus(
                event.target.value as HealthcareAffiliationStatus,
              )
            }
            className="mt-2 w-full rounded-lg border border-gray-300 bg-white p-3"
          >
            <option value="ALL">Todos</option>
            <option value="ACTIVE">Activos</option>
            <option value="INACTIVE">Inactivos</option>
          </select>
        </label>

        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            applySearch();
          }}
        >
          <Input
            label="Buscar hospital"
            type="search"
            value={searchInput}
            maxLength={100}
            placeholder="Nombre del hospital"
            disabled={saving || pendingAffiliation !== null}
            onChange={(event) =>
              setSearchInput(event.target.value)
            }
          />

          <Button
            type="submit"
            variant="outline"
            disabled={saving || pendingAffiliation !== null}
          >
            Buscar
          </Button>
        </form>
      </div>


      {feedback ? (
        <div
          role={
            feedback.type === 'error'
              ? 'alert'
              : 'status'
          }
          className={
            feedback.type === 'success'
              ? 'rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800'
              : 'rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700'
          }
        >
          {feedback.message}
        </div>
      ) : null}

      {loading ? (
        <div role="status">
          <Loading message="Cargando afiliaciones..." />
        </div>
      ) : null}

      {currentResult?.status === 'error' ? (
        <div className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <p role="alert" className="text-sm text-red-700">
            {currentResult.message}
          </p>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={saving || pendingAffiliation !== null}
          >
            Reintentar
          </Button>
        </div>
      ) : null}

      {data ? (
        <>
          {data.items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 p-5 text-center">
              <p className="font-medium text-gray-900">
                Sin afiliaciones para mostrar
              </p>

              <p className="mt-1 text-sm text-gray-600">
                No se encontraron hospitales para
                los filtros seleccionados.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200">
              {data.items.map((affiliation) => {
                const effectivelyActive =
                  doctorIsActive &&
                  affiliation.isActive &&
                  affiliation.hospital.isActive;

                return (
                  <li
                    key={affiliation.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-4"
                  >
                    <div>
                      <p className="font-semibold text-gray-900">
                        {affiliation.hospital.name}
                      </p>

                      <p className="text-sm text-gray-600">
                        {affiliation.hospital.city},{' '}
                        {affiliation.hospital.state}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        label={
                          effectivelyActive
                            ? 'Activo'
                            : 'Inactivo'
                        }
                        tone={
                          effectivelyActive
                            ? 'success'
                            : 'neutral'
                        }
                      />

                      {affiliation.isPreferred ? (
                        <StatusBadge
                          label="Preferido"
                          tone="success"
                        />
                      ) : null}

                      {isEligible(affiliation) ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={saving || pendingAffiliation !== null}
                          aria-label={`Establecer ${affiliation.hospital.name} como preferido`}
                          onClick={() =>
                            openPreferenceDialog(affiliation)
                          }
                        >
                          Establecer preferido
                        </Button>
                      ) : null}

                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-gray-600">
              {data.pagination.totalItems} afiliaciones
            </p>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="Página anterior de afiliaciones"
                disabled={
                  saving ||
                  pendingAffiliation !== null ||
                  data.pagination.page <= 1
                }
                onClick={() =>
                  changePage(data.pagination.page - 1)
                }
              >
                Anterior
              </Button>

              <span className="text-sm text-gray-600">
                {data.pagination.totalPages === 0
                  ? '0 de 0'
                  : `${data.pagination.page} de ${data.pagination.totalPages}`}
              </span>

              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="Página siguiente de afiliaciones"
                disabled={
                  saving ||
                  pendingAffiliation !== null ||
                  data.pagination.page >= data.pagination.totalPages
                }
                onClick={() =>
                  changePage(data.pagination.page + 1)
                }
              >
                Siguiente
              </Button>
            </div>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        isOpen={pendingAffiliation !== null}
        title="Establecer hospital preferido"
        message={
          <div className="space-y-3">
            <p>
              ¿Deseas establecer{' '}
              <strong>
                {pendingAffiliation?.hospital.name}
              </strong>{' '}
              como hospital preferido de este médico?
            </p>

            <p className="text-sm text-gray-600">
              Si existe otro hospital preferido,
              será reemplazado. Las afiliaciones y
              los casos existentes se conservarán.
            </p>
          </div>
        }
        confirmText="Establecer preferido"
        cancelText="Cancelar"
        confirmVariant="primary"
        loading={saving}
        loadingText="Actualizando..."
        onClose={closePreferenceDialog}
        onConfirm={() => void confirmPreference()}
      />
    </section>
  );
}
