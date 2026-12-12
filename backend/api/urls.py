from django.urls import path

from . import fixed_room_views, views

urlpatterns = [
    path(
        "v1/health",
        views.HealthCheckAPI.as_view(),
    ),
    path(
        "v1/chrome-extension/version-check",
        views.ChromeExtensionVersionCheckAPI.as_view(),
    ),
    path(
        "v1/announcements",
        views.AnnouncementsActiveAPI.as_view(),
    ),
    path("v1/rooms", views.RoomByCodeAPI.as_view()),
    path("v1/rooms/<uuid:room_id>", views.RoomDetailAPI.as_view()),
    path("v1/fixed-rooms", fixed_room_views.FixedRoomCollectionAPI.as_view()),
    # ``<str:code>`` より先に置く（``owned`` もコードの位置に当たる）。
    path("v1/fixed-rooms/owned", fixed_room_views.FixedRoomOwnedAPI.as_view()),
    path("v1/fixed-rooms/<str:code>", fixed_room_views.FixedRoomDetailAPI.as_view()),
    path(
        "v1/fixed-rooms/<str:code>/session",
        fixed_room_views.FixedRoomSessionAPI.as_view(),
    ),
    path(
        "v1/fixed-rooms/<str:code>/rotate",
        fixed_room_views.FixedRoomRotateAPI.as_view(),
    ),
    path(
        "v1/fixed-rooms/<str:code>/history",
        fixed_room_views.FixedRoomHistoryAPI.as_view(),
    ),
    path(
        "v1/statistics/active-user-per-day",
        views.ActiveUserPerDayAPI.as_view(),
    ),
    path(
        "v1/statistics/hourly-average-user",
        views.HourlyAverageUserAPI.as_view(),
    ),
    path(
        "v1/statistics/weekday-average-user",
        views.WeekdayAverageUserAPI.as_view(),
    ),
    path(
        "v1/statistics/active-room-per-day",
        views.ActiveRoomPerDayAPI.as_view(),
    ),
    path("v1/statistics/reaction-count", views.ReactionCountAPI.as_view()),
    path("v1/statistics/reaction-all-count", views.ReactionAllCountAPI.as_view()),
    path("v1/statistics/effect-count", views.EffectCountAPI.as_view()),
    path("v1/statistics/room-all-count", views.RoomAllCountAPI.as_view()),
    path("v1/statistics/user-all-count", views.UserAllCountAPI.as_view()),
    path("v1/statistics/room-alive-count", views.RoomAliveCountAPI.as_view()),
    path("v1/statistics/user-alive-count", views.UserAliveCountAPI.as_view()),
]
