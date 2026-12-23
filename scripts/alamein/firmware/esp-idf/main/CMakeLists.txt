idf_component_register(SRCS "bench.c" INCLUDE_DIRS "../../BlazeBench" REQUIRES esp_driver_uart esp_timer)
if(BLAZE_EXAMPLE_CONTROLLER)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BLAZE_EXAMPLE_CONTROLLER)
endif()
