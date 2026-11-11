{{/* Chart name, optionally overridden. */}}
{{- define "edura.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Release-scoped name used as the prefix of every object. */}}
{{- define "edura.fullname" -}}
{{- printf "%s-%s" .Release.Name (include "edura.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Labels shared by every object. */}}
{{- define "edura.labels" -}}
app.kubernetes.io/name: {{ include "edura.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/part-of: edura
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | quote }}
{{- end -}}

{{/* Selector labels for one component. Call with (dict "root" $ "component" "api"). */}}
{{- define "edura.selectorLabels" -}}
app.kubernetes.io/name: {{ include "edura.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/* Image reference. Call with (dict "root" $ "image" .Values.api.image). */}}
{{- define "edura.image" -}}
{{- printf "%s/%s:%s" .root.Values.global.imageRegistry .image .root.Values.global.imageTag -}}
{{- end -}}

{{/* Environment shared by all workloads: the ConfigMap plus the secret from External Secrets. Call with $. */}}
{{- define "edura.envFrom" -}}
- configMapRef:
    name: {{ include "edura.fullname" . }}-config
- secretRef:
    name: {{ .Values.secrets.name }}
{{- end -}}
