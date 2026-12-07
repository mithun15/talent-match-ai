import {
  Controller,
  FileTypeValidator,
  MaxFileSizeValidator,
  ParseFilePipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { ResumeService } from "./resume.service";

const maxResumeSize = 5 * 1024 * 1024;

@Controller("resumes")
export class ResumeController {
  constructor(private readonly resumeService: ResumeService) {}

  @Post("upload")
  @UseInterceptors(
    FileInterceptor("resume", {
      storage: memoryStorage(),
      limits: { fileSize: maxResumeSize },
    }),
  )
  async uploadResume(
    @UploadedFile(
      new ParseFilePipe({
        fileIsRequired: true,
        validators: [
          new MaxFileSizeValidator({ maxSize: maxResumeSize }),
          new FileTypeValidator({
            fileType:
              /^application\/(pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/,
          }),
        ],
      }),
    )
    file: Express.Multer.File,
  ) {
    return this.resumeService.save(file);
  }
}
