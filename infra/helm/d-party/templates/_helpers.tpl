{{/*
共通ヘルパ。
*/}}

{{- define "d-party.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "d-party.fullname" -}}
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

{{- define "d-party.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: d-party
app.kubernetes.io/version: {{ .Values.django.image.tag | quote }}
{{- end -}}

{{/* コンポーネント別 selector ラベル */}}
{{- define "d-party.selectorLabels" -}}
app.kubernetes.io/name: {{ include "d-party.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* 各コンポーネントの完全名 */}}
{{- define "d-party.django.fullname" -}}{{ include "d-party.fullname" . }}-django{{- end -}}
{{- define "d-party.frontend.fullname" -}}{{ include "d-party.fullname" . }}-frontend{{- end -}}
{{- define "d-party.nginx.fullname" -}}{{ include "d-party.fullname" . }}-nginx{{- end -}}
{{- define "d-party.postgres.fullname" -}}{{ include "d-party.fullname" . }}-postgres{{- end -}}
{{- define "d-party.redis.fullname" -}}{{ include "d-party.fullname" . }}-redis{{- end -}}
{{- define "d-party.closeExpiredRooms.fullname" -}}{{ include "d-party.fullname" . }}-close-expired-rooms{{- end -}}

{{/* 機微値を載せる Secret 名（existingSecret 優先） */}}
{{- define "d-party.secretName" -}}
{{- if .Values.secret.existingSecret -}}
{{- .Values.secret.existingSecret -}}
{{- else -}}
{{- include "d-party.fullname" . }}-secret
{{- end -}}
{{- end -}}

{{/* 非機微 env を載せる ConfigMap 名 */}}
{{- define "d-party.configName" -}}{{ include "d-party.fullname" . }}-config{{- end -}}

{{/*
PriorityClass 名を解決する（stateful / app）。name が空なら何も出力しない
（pod spec 側で空行にならないよう with でガードして使う）。
*/}}
{{- define "d-party.priorityClassName.stateful" -}}{{ .Values.priorityClass.stateful.name }}{{- end -}}
{{- define "d-party.priorityClassName.app" -}}{{ .Values.priorityClass.app.name }}{{- end -}}

{{/*
backend イメージを使うコンテナ（django / migrate / collectstatic）が読む接続先の env。
ホストはコンポーネント名から、ポート・ユーザー・DB 名は values から導出する。
*/}}
{{- define "d-party.connectionEnv" -}}
- name: DATABASE_HOST
  value: {{ include "d-party.postgres.fullname" . | quote }}
- name: DATABASE_PORT
  value: {{ .Values.postgres.service.port | quote }}
- name: DATABASE_USER
  value: {{ .Values.postgres.auth.username | quote }}
- name: POSTGRES_DB
  value: {{ .Values.postgres.auth.database | quote }}
- name: REDIS_HOST
  value: {{ include "d-party.redis.fullname" . | quote }}
- name: REDIS_PORT
  value: {{ .Values.redis.service.port | quote }}
{{- /* frontend の SSR が BACKEND_INTERNAL_ORIGIN で呼ぶ Service 名。ALLOWED_HOSTS に入れる。 */}}
- name: DJANGO_INTERNAL_HOST
  value: {{ include "d-party.django.fullname" . | quote }}
{{- end -}}

{{/*
PostgreSQL のバックアップ（templates/postgres-backup-cronjob.yaml）と、手で戻す Job
（templates/postgres-restore-job.yaml）が共有する部分。スクリプトは files/backup/ にあり、
compose の backup profile と同じ環境変数を読む。
*/}}
{{- define "d-party.backup.fullname" -}}{{ include "d-party.fullname" . }}-postgres-backup{{- end -}}
{{- define "d-party.restore.fullname" -}}{{ include "d-party.fullname" . }}-postgres-restore{{- end -}}

{{/* backup.enabled のときに要る本番の値。どれかが空なら render を止める。 */}}
{{- define "d-party.backup.validate" -}}
{{- if not .Values.backup.s3.endpoint -}}
{{- fail "backup.enabled には backup.s3.endpoint が要る（例 https://<アカウント ID>.r2.cloudflarestorage.com）" -}}
{{- end -}}
{{- if not .Values.backup.s3.bucket -}}
{{- fail "backup.enabled には backup.s3.bucket が要る" -}}
{{- end -}}
{{- if not .Values.backup.existingSecret -}}
{{- fail "backup.enabled には backup.existingSecret が要る（S3_ACCESS_KEY_ID · S3_SECRET_ACCESS_KEY · BACKUP_CRYPT_PASSWORD を持つ Secret）" -}}
{{- end -}}
{{- end -}}

{{/* postgres のイメージで動かすコンテナ（dump · restore）。書き込みは emptyDir だけなので、ルートを読み取り専用にする。 */}}
{{- define "d-party.backup.pgSecurityContext" -}}
{{- toYaml (merge (dict "readOnlyRootFilesystem" true) (deepCopy .Values.postgres.securityContext)) -}}
{{- end -}}

{{/* postgres のイメージで動かすコンテナの env。名前は postgres のコンテナと同じ。 */}}
{{- define "d-party.backup.pgEnv" -}}
- name: BACKUP_WORK_DIR
  value: /work
- name: PGHOST
  value: {{ include "d-party.postgres.fullname" . | quote }}
- name: PGPORT
  value: {{ .Values.postgres.service.port | quote }}
- name: POSTGRES_USER
  value: {{ .Values.postgres.auth.username | quote }}
- name: POSTGRES_DB
  value: {{ .Values.postgres.auth.database | quote }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "d-party.secretName" . }}
      key: POSTGRES_PASSWORD
{{- end -}}

{{/* rclone のイメージで動かすコンテナの env。鍵と crypt のパスワードは backup.existingSecret から。 */}}
{{- define "d-party.backup.rcloneEnv" -}}
- name: BACKUP_WORK_DIR
  value: /work
- name: HOME
  value: /tmp
- name: RCLONE_CACHE_DIR
  value: /tmp/rclone
- name: BACKUP_S3_PROVIDER
  value: {{ .Values.backup.s3.provider | quote }}
- name: BACKUP_S3_ENDPOINT
  value: {{ .Values.backup.s3.endpoint | quote }}
- name: BACKUP_S3_REGION
  value: {{ .Values.backup.s3.region | quote }}
- name: BACKUP_S3_BUCKET
  value: {{ .Values.backup.s3.bucket | quote }}
- name: BACKUP_S3_PREFIX
  value: {{ .Values.backup.s3.prefix | quote }}
{{- range list "S3_ACCESS_KEY_ID" "S3_SECRET_ACCESS_KEY" "BACKUP_CRYPT_PASSWORD" }}
- name: {{ . }}
  valueFrom:
    secretKeyRef:
      name: {{ $.Values.backup.existingSecret }}
      key: {{ . }}
{{- end }}
{{- end -}}

{{/* /backup はスクリプト（ConfigMap）、/work は 2 つのコンテナが dump を受け渡す場所、/tmp は一時ファイル。 */}}
{{- define "d-party.backup.volumeMounts" -}}
- name: scripts
  mountPath: /backup
  readOnly: true
- name: work
  mountPath: /work
- name: tmp
  mountPath: /tmp
{{- end -}}

{{- define "d-party.backup.volumes" -}}
- name: scripts
  configMap:
    name: {{ include "d-party.backup.fullname" . }}
    defaultMode: 0444
- name: work
  emptyDir: {}
- name: tmp
  emptyDir: {}
{{- end -}}
