package com.cinematv.app.player

import android.content.Context
import android.opengl.GLES20
import androidx.media3.common.Effect
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BaseGlShaderProgram
import androidx.media3.effect.Contrast
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import androidx.media3.effect.HslAdjustment

/**
 * Real-time GPU picture enhancement effects for Android TV (480p/720p -> 1080p/4K):
 * 1) 5-tap unsharp-mask edge sharpening shader
 * 2) Subtle contrast boost (+14%)
 * 3) Subtle color vibrance (+10% saturation)
 */
@UnstableApi
object TvUpscaleEffects {
    fun createEffects(sharpness: Float = 0.45f): List<Effect> = listOf(
        TvSharpenGlEffect(sharpness),
        Contrast(0.14f),
        HslAdjustment.Builder().adjustSaturation(10f).build(),
    )
}

@UnstableApi
private class TvSharpenGlEffect(private val sharpness: Float) : GlEffect {
    override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram {
        return TvSharpenShaderProgram(useHdr, sharpness)
    }

    override fun isNoOp(inputWidth: Int, inputHeight: Int): Boolean = sharpness <= 0.01f
}

@UnstableApi
private class TvSharpenShaderProgram(
    useHdr: Boolean,
    private val sharpness: Float,
) : BaseGlShaderProgram(useHdr, 1) {

    private var glProgram: GlProgram? = null
    private var texelWidth = 1f / 1280f
    private var texelHeight = 1f / 720f

    init {
        glProgram = GlProgram(VERTEX_SHADER, FRAGMENT_SHADER).apply {
            setBufferAttribute(
                "aFramePosition",
                floatArrayOf(
                    -1f, -1f, 0f, 1f,
                    1f, -1f, 0f, 1f,
                    -1f, 1f, 0f, 1f,
                    1f, 1f, 0f, 1f,
                ),
                4,
            )
            setFloatsUniform("uSharpness", floatArrayOf(sharpness))
        }
    }

    override fun configure(inputWidth: Int, inputHeight: Int): Size {
        texelWidth = if (inputWidth > 0) 1f / inputWidth.toFloat() else 1f / 1280f
        texelHeight = if (inputHeight > 0) 1f / inputHeight.toFloat() else 1f / 720f
        return Size(inputWidth, inputHeight)
    }

    override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
        val program = glProgram ?: return
        program.use()
        program.setSamplerTexIdUniform("uTexSampler", inputTexId, 0)
        program.setFloatsUniform("uTexelSize", floatArrayOf(texelWidth, texelHeight))
        program.setFloatsUniform("uSharpness", floatArrayOf(sharpness))
        program.bindAttributesAndUniforms()
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    }

    override fun release() {
        super.release()
        glProgram?.delete()
        glProgram = null
    }

    companion object {
        private const val VERTEX_SHADER = """
            attribute vec4 aFramePosition;
            varying vec2 vTexSamplingCoord;
            void main() {
                gl_Position = aFramePosition;
                vTexSamplingCoord = aFramePosition.xy * 0.5 + 0.5;
            }
        """

        private const val FRAGMENT_SHADER = """
            precision mediump float;
            uniform sampler2D uTexSampler;
            uniform vec2 uTexelSize;
            uniform float uSharpness;
            varying vec2 vTexSamplingCoord;
            void main() {
                vec4 c = texture2D(uTexSampler, vTexSamplingCoord);
                vec3 n = texture2D(uTexSampler, vTexSamplingCoord + vec2(0.0, -uTexelSize.y)).rgb;
                vec3 s = texture2D(uTexSampler, vTexSamplingCoord + vec2(0.0, uTexelSize.y)).rgb;
                vec3 e = texture2D(uTexSampler, vTexSamplingCoord + vec2(uTexelSize.x, 0.0)).rgb;
                vec3 w = texture2D(uTexSampler, vTexSamplingCoord + vec2(-uTexelSize.x, 0.0)).rgb;
                vec3 blur = (n + s + e + w) * 0.25;
                vec3 sharpened = clamp(c.rgb + (c.rgb - blur) * (uSharpness * 2.2), 0.0, 1.0);
                gl_FragColor = vec4(sharpened, c.a);
            }
        """
    }
}
