{{/*
共通ヘルパ。スクリプトは files/ にあり、compose の backup profile と同じ環境変数を読む。
*/}}

{{- define "d-party-backup.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "d-party-backup.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "d-party-backup.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: d-party
{{- end -}}

{{- define "d-party-backup.selectorLabels" -}}
app.kubernetes.io/name: {{ include "d-party-backup.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* 本番の値（endpoint · bucket · Secret）。どれかが空なら render を止める。 */}}
{{- define "d-party-backup.validate" -}}
{{- if not .Values.s3.endpoint -}}
{{- fail "s3.endpoint が要る（例 https://<アカウント ID>.r2.cloudflarestorage.com）" -}}
{{- end -}}
{{- if not .Values.s3.bucket -}}
{{- fail "s3.bucket が要る" -}}
{{- end -}}
{{- if not .Values.existingSecret -}}
{{- fail "existingSecret が要る（S3_ACCESS_KEY_ID · S3_SECRET_ACCESS_KEY · BACKUP_CRYPT_PASSWORD を持つ Secret）" -}}
{{- end -}}
{{- end -}}

{{/* Pod の共通部分（CronJob と、手で戻す Job）。 */}}
{{- define "d-party-backup.podSpec" -}}
# どのコンテナも Kubernetes API を使わない。
automountServiceAccountToken: false
restartPolicy: Never
{{- with .Values.priorityClassName }}
priorityClassName: {{ . }}
{{- end }}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/* postgres のイメージで動かすコンテナ（dump · restore）の env。名前は postgres のコンテナと同じ。 */}}
{{- define "d-party-backup.pgEnv" -}}
- name: BACKUP_WORK_DIR
  value: /work
- name: PGHOST
  value: {{ .Values.postgres.host | quote }}
- name: PGPORT
  value: {{ .Values.postgres.port | quote }}
- name: POSTGRES_USER
  value: {{ .Values.postgres.username | quote }}
- name: POSTGRES_DB
  value: {{ .Values.postgres.database | quote }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ .Values.postgres.passwordSecret.name }}
      key: {{ .Values.postgres.passwordSecret.key }}
{{- end -}}

{{/* rclone のイメージで動かすコンテナ（upload · fetch）の env。鍵と crypt のパスワードは existingSecret から。 */}}
{{- define "d-party-backup.rcloneEnv" -}}
- name: BACKUP_WORK_DIR
  value: /work
- name: HOME
  value: /tmp
- name: RCLONE_CACHE_DIR
  value: /tmp/rclone
- name: BACKUP_S3_PROVIDER
  value: {{ .Values.s3.provider | quote }}
- name: BACKUP_S3_ENDPOINT
  value: {{ .Values.s3.endpoint | quote }}
- name: BACKUP_S3_REGION
  value: {{ .Values.s3.region | quote }}
- name: BACKUP_S3_BUCKET
  value: {{ .Values.s3.bucket | quote }}
- name: BACKUP_S3_PREFIX
  value: {{ .Values.s3.prefix | quote }}
{{- range list "S3_ACCESS_KEY_ID" "S3_SECRET_ACCESS_KEY" "BACKUP_CRYPT_PASSWORD" }}
- name: {{ . }}
  valueFrom:
    secretKeyRef:
      name: {{ $.Values.existingSecret }}
      key: {{ . }}
{{- end }}
{{- end -}}

{{/* /backup はスクリプト（ConfigMap）、/work は 2 つのコンテナが dump を受け渡す場所、/tmp は一時ファイル。 */}}
{{- define "d-party-backup.volumeMounts" -}}
- name: scripts
  mountPath: /backup
  readOnly: true
- name: work
  mountPath: /work
- name: tmp
  mountPath: /tmp
{{- end -}}

{{- define "d-party-backup.volumes" -}}
- name: scripts
  configMap:
    name: {{ include "d-party-backup.fullname" . }}
    defaultMode: 0444
- name: work
  emptyDir: {}
- name: tmp
  emptyDir: {}
{{- end -}}
